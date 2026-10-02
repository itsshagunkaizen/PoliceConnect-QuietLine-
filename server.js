require('dotenv').config();

const crypto = require('crypto');
const path = require('path');
const localStorage = require('./storage/local-storage');

const {
  SignJWT,
  jwtVerify
} = require('jose');

const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { Pool } = require('pg');
const { z } = require('zod');
const multer = require('multer');
const { Server: SocketIOServer } = require('socket.io');
const fileTypePromise = import('file-type');
const bcrypt = require('bcrypt');


/* ============================================================
   ENVIRONMENT
   ============================================================ */

const requiredEnv = [
  'DATABASE_URL',
  'SESSION_SECRET',
  'AUTH_SECRET'
];

const missingEnv = requiredEnv.filter(
  (key) => !process.env[key]
);

if (missingEnv.length > 0) {
  throw new Error(
    `Missing required environment variables: ${missingEnv.join(', ')}`
  );
}


/* ============================================================
   APP SETUP
   ============================================================ */

const app = express();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 10 * 1024 * 1024,
    files: 1
  }
});

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 10,
  ssl:
    process.env.NODE_ENV === 'production'
      ? {
          rejectUnauthorized: true
        }
      : undefined
});


/* ============================================================
   RATE LIMITING
   ============================================================ */

const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 120,
  standardHeaders: true,
  legacyHeaders: false
});

const officerLoginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,

  message: {
    error:
      'Too many login attempts. Please try again later.'
  }
});


/* ============================================================
   SECURITY HEADERS / MIDDLEWARE
   ============================================================ */

app.disable('x-powered-by');

app.use(
  helmet({
    contentSecurityPolicy: false
  })
);

app.use(
  cors({
    origin:
      process.env.ALLOWED_ORIGIN ||
      'http://localhost:8090'
  })
);

app.use(
  express.json({
    limit: '32kb'
  })
);

app.use(
  '/api',
  apiLimiter
);

app.use(
  express.static(
    path.join(__dirname)
  )
);


/* ============================================================
   SECURITY HELPERS
   ============================================================ */

function generateSessionToken() {
  return crypto
    .randomBytes(32)
    .toString('base64url');
}


function hashSessionToken(token) {
  return crypto
    .createHash('sha256')
    .update(
      `${process.env.SESSION_SECRET}:${token}`
    )
    .digest('hex');
}


function constantTimeEqualHex(a, b) {
  const left = Buffer.from(a, 'hex');
  const right = Buffer.from(b, 'hex');

  if (left.length !== right.length) {
    return false;
  }

  return crypto.timingSafeEqual(
    left,
    right
  );
}


/* ============================================================
   VALIDATION
   ============================================================ */

const uuidSchema =
  z.string().uuid();


const createSessionSchema =
  z.object({
    officerId:
      uuidSchema,

    jurisdictionId:
      uuidSchema,

    emergencyNoticeAcknowledged:
      z.boolean()
  });


const messageSchema =
  z.object({
    type:
      z.enum([
        'TEXT',
        'VOICE',
        'VOICE_REQUEST',
        'VIDEO_REQUEST',
        'SYSTEM_EVENT'
      ]),

    body:
      z
        .string()
        .trim()
        .min(1)
        .max(5000)
  });


/* ============================================================
   OFFICER AUTHENTICATION
   ============================================================ */

const authSecret =
  new TextEncoder().encode(
    process.env.AUTH_SECRET
  );


async function createOfficerToken(user) {
  return new SignJWT({
    role:
      user.role,

    displayName:
      user.display_name
  })
    .setProtectedHeader({
      alg: 'HS256'
    })
    .setSubject(user.id)
    .setIssuedAt()
    .setExpirationTime('8h')
    .sign(authSecret);
}


async function requireOfficer(
  request,
  response,
  next
) {
  try {
    const authorization =
      request.get('authorization') || '';

    if (
      !authorization.startsWith(
        'Bearer '
      )
    ) {
      return response
        .status(401)
        .json({
          error:
            'Officer authentication is required.'
        });
    }

    const token =
      authorization
        .slice('Bearer '.length)
        .trim();

    if (!token) {
      return response
        .status(401)
        .json({
          error:
            'Invalid officer credentials.'
        });
    }

    const {
      payload
    } = await jwtVerify(
      token,
      authSecret,
      {
        algorithms: ['HS256']
      }
    );

    if (
      typeof payload.sub !== 'string' ||
      typeof payload.role !== 'string'
    ) {
      return response
        .status(401)
        .json({
          error:
            'Invalid officer credentials.'
        });
    }

    const result =
      await pool.query(
        `
        SELECT
          u.id,
          u.display_name,
          u.role,
          u.active,

          o.id AS officer_id,
          o.designation,
          o.verification_status,
          o.active AS officer_active

        FROM users u

        JOIN officer_profiles o
          ON o.user_id = u.id

        WHERE
          u.id = $1
          AND u.active = true
          AND o.active = true
          AND o.verification_status = 'VERIFIED'

        LIMIT 1
        `,
        [payload.sub]
      );

    if (!result.rowCount) {
      return response
        .status(403)
        .json({
          error:
            'Officer account is inactive or not authorized.'
        });
    }

    const user =
      result.rows[0];

    if (
      user.role !==
      payload.role
    ) {
      return response
        .status(403)
        .json({
          error:
            'Officer role validation failed.'
        });
    }

    request.officer =
      user;

    next();

  } catch (error) {

    return response
      .status(401)
      .json({
        error:
          'Invalid or expired officer credentials.'
      });
  }
}


/* ============================================================
   CITIZEN SESSION AUTHENTICATION
   ============================================================ */

/*
 * IMPORTANT SESSION LIFECYCLE RULE
 *
 * A communication session does NOT automatically expire.
 *
 * It remains OPEN when:
 *
 * - citizen refreshes the page
 * - citizen closes/reopens the browser
 * - citizen temporarily loses internet
 * - officer temporarily goes offline
 * - Socket.IO disconnects
 * - citizen closes the chat modal
 *
 * The session becomes CLOSED only when:
 *
 * - citizen explicitly ends it
 * OR
 * - officer explicitly closes it
 *
 * expires_at is therefore informational/nullable and is
 * NOT used as an authentication expiry condition.
 */

async function requireSession(
  request,
  response,
  next
) {
  try {

    const authorization =
      request.get('authorization') || '';

    if (
      !authorization.startsWith(
        'Bearer '
      )
    ) {
      return response
        .status(401)
        .json({
          error:
            'Session authentication is required.'
        });
    }

    const token =
      authorization
        .slice('Bearer '.length)
        .trim();

    if (
      !token ||
      token.length < 40
    ) {
      return response
        .status(401)
        .json({
          error:
            'Invalid session credentials.'
        });
    }

    const suppliedHash =
      hashSessionToken(token);

    const result =
      await pool.query(
        `
        SELECT
          id,
          officer_id,
          jurisdiction_id,
          status,
          expires_at

        FROM communication_sessions

        WHERE
          access_token_hash = $1

        LIMIT 1
        `,
        [suppliedHash]
      );

    if (!result.rowCount) {
      return response
        .status(401)
        .json({
          error:
            'Invalid session.'
        });
    }

    const session =
      result.rows[0];

    /*
     * ONLY STATUS determines whether
     * the session is currently usable.
     *
     * DO NOT check expires_at here.
     */
    if (
      session.status !== 'OPEN'
    ) {
      return response
        .status(401)
        .json({
          error:
            'Session is no longer available.'
        });
    }

    request.session =
      session;

    next();

  } catch (error) {
    next(error);
  }
}


/* ============================================================
   OFFICER LOGIN
   ============================================================ */

const officerLoginSchema =
  z.object({
    username:
      z
        .string()
        .trim()
        .min(1)
        .max(100),

    password:
      z
        .string()
        .min(1)
        .max(200)
  });


app.post(
  '/api/officer/login',
  officerLoginLimiter,
  async (
    request,
    response,
    next
  ) => {

    try {

      const parsed =
        officerLoginSchema.safeParse(
          request.body
        );

      if (!parsed.success) {
        return response
          .status(400)
          .json({
            error:
              'Username and password are required.'
          });
      }

      const {
        username,
        password
      } = parsed.data;

      const result =
        await pool.query(
          `
          SELECT
            u.id,
            u.username,
            u.display_name,
            u.role,
            u.password_hash,
            u.active,

            o.id AS officer_id,
            o.designation,
            o.verification_status,
            o.active AS officer_active

          FROM users u

          JOIN officer_profiles o
            ON o.user_id = u.id

          WHERE
            u.username = $1

          LIMIT 1
          `,
          [username]
        );

      /*
       * Do not reveal whether
       * the username exists.
       */
      if (!result.rowCount) {
        return response
          .status(401)
          .json({
            error:
              'Invalid username or password.'
          });
      }

      const user =
        result.rows[0];

      if (
        !user.active ||
        !user.officer_active ||
        user.verification_status !==
          'VERIFIED' ||
        !user.password_hash
      ) {
        return response
          .status(403)
          .json({
            error:
              'This officer account is not currently authorized.'
          });
      }

      const passwordMatches =
        await bcrypt.compare(
          password,
          user.password_hash
        );

      if (!passwordMatches) {
        return response
          .status(401)
          .json({
            error:
              'Invalid username or password.'
          });
      }

      await pool.query(
        `
        UPDATE users
        SET
          last_login_at = now()

        WHERE
          id = $1
        `,
        [user.id]
      );

      const accessToken =
        await createOfficerToken(
          user
        );

      response.json({
        officer: {
          id:
            user.officer_id,

          userId:
            user.id,

          name:
            user.display_name,

          role:
            user.designation,

          accountRole:
            user.role,

          verificationStatus:
            user.verification_status
        },

        accessToken
      });

    } catch (error) {
      next(error);
    }
  }
);


/* ============================================================
   OFFICER SESSION INBOX
   ============================================================ */

app.get(
  '/api/officer/sessions',
  requireOfficer,
  async (
    request,
    response,
    next
  ) => {

    try {

      const result =
        await pool.query(
          `
          SELECT
            s.id,
            s.status,
            s.urgency,
            s.created_at,
            s.expires_at,
            s.closed_at,

            j.id AS jurisdiction_id,
            j.name AS jurisdiction_name,

            pu.name AS police_unit_name,

            d.name AS district_name,

            st.name AS state_name,

            (
              SELECT
                m.body

              FROM messages m

              WHERE
                m.session_id = s.id

              ORDER BY
                m.created_at DESC

              LIMIT 1
            ) AS latest_message,

            (
              SELECT
                m.created_at

              FROM messages m

              WHERE
                m.session_id = s.id

              ORDER BY
                m.created_at DESC

              LIMIT 1
            ) AS latest_message_at

          FROM communication_sessions s

          JOIN jurisdictions j
            ON j.id =
               s.jurisdiction_id

          JOIN police_units pu
            ON pu.id =
               j.police_unit_id

          JOIN districts d
            ON d.id =
               pu.district_id

          JOIN states st
            ON st.id =
               d.state_id

          JOIN officer_jurisdictions oj
            ON oj.jurisdiction_id =
               s.jurisdiction_id

          WHERE
            oj.officer_id = $1
            AND oj.ended_at IS NULL
            AND s.officer_id = $1

            /*
             * Officer inbox contains
             * ACTIVE sessions only.
             */
            AND s.status = 'OPEN'

          ORDER BY
            COALESCE(
              (
                SELECT
                  m.created_at

                FROM messages m

                WHERE
                  m.session_id =
                    s.id

                ORDER BY
                  m.created_at DESC

                LIMIT 1
              ),
              s.created_at
            ) DESC
          `,
          [
            request.officer.officer_id
          ]
        );

      response.json({
        sessions:
          result.rows.map(
            (row) => ({
              id:
                row.id,

              status:
                row.status,

              urgency:
                row.urgency,

              createdAt:
                row.created_at,

              expiresAt:
                null,

              closedAt:
                row.closed_at,

              jurisdiction: {
                id:
                  row.jurisdiction_id,

                name:
                  row.jurisdiction_name,

                policeUnit:
                  row.police_unit_name,

                district:
                  row.district_name,

                state:
                  row.state_name
              },

              latestMessage:
                row.latest_message
                  ? {
                      body:
                        row.latest_message,

                      createdAt:
                        row.latest_message_at
                    }
                  : null
            })
          )
      });

    } catch (error) {
      next(error);
    }
  }
);

/* ============================================================
   JURISDICTION / DIRECTORY ENDPOINTS
   ============================================================ */

app.get(
  '/api/states',
  async (
    request,
    response,
    next
  ) => {

    try {

      const result =
        await pool.query(
          `
          SELECT
            id,
            code,
            name

          FROM states

          WHERE
            active = true

          ORDER BY
            name ASC
          `
        );

      response.json({
        states:
          result.rows
      });

    } catch (error) {
      next(error);
    }
  }
);


app.get(
  '/api/districts',
  async (
    request,
    response,
    next
  ) => {

    try {

      const stateId =
        request.query.stateId;

      const parsed =
        uuidSchema.safeParse(
          stateId
        );

      if (!parsed.success) {
        return response
          .status(400)
          .json({
            error:
              'A valid stateId is required.'
          });
      }

      const result =
        await pool.query(
          `
          SELECT
            id,
            state_id,
            code,
            name

          FROM districts

          WHERE
            state_id = $1
            AND active = true

          ORDER BY
            name ASC
          `,
          [stateId]
        );

      response.json({
        districts:
          result.rows
      });

    } catch (error) {
      next(error);
    }
  }
);


app.get(
  '/api/police-units',
  async (
    request,
    response,
    next
  ) => {

    try {

      const districtId =
        request.query.districtId;

      const parsed =
        uuidSchema.safeParse(
          districtId
        );

      if (!parsed.success) {
        return response
          .status(400)
          .json({
            error:
              'A valid districtId is required.'
          });
      }

      const result =
        await pool.query(
          `
          SELECT
            id,
            district_id,
            code,
            name,
            unit_type

          FROM police_units

          WHERE
            district_id = $1
            AND active = true

          ORDER BY
            name ASC
          `,
          [districtId]
        );

      response.json({
        policeUnits:
          result.rows
      });

    } catch (error) {
      next(error);
    }
  }
);


app.get(
  '/api/jurisdictions',
  async (
    request,
    response,
    next
  ) => {

    try {

      const policeUnitId =
        request.query.policeUnitId;

      const parsed =
        uuidSchema.safeParse(
          policeUnitId
        );

      if (!parsed.success) {
        return response
          .status(400)
          .json({
            error:
              'A valid policeUnitId is required.'
          });
      }

      const result =
        await pool.query(
          `
          SELECT
            id,
            police_unit_id,
            name,
            description

          FROM jurisdictions

          WHERE
            police_unit_id = $1
            AND active = true

          ORDER BY
            name ASC
          `,
          [policeUnitId]
        );

      response.json({
        jurisdictions:
          result.rows
      });

    } catch (error) {
      next(error);
    }
  }
);


/* ============================================================
   OFFICER DIRECTORY
   ============================================================ */

app.get(
  '/api/officers',
  async (
    request,
    response,
    next
  ) => {

    try {

      const jurisdictionId =
        request.query.jurisdictionId;

      const parsed =
        uuidSchema.safeParse(
          jurisdictionId
        );

      if (!parsed.success) {
        return response
          .status(400)
          .json({
            error:
              'A valid jurisdictionId is required.'
          });
      }

      const result =
        await pool.query(
          `
          SELECT
            o.id,
            u.display_name,
            o.designation,
            o.verification_status,

            /*
             * Online presence is separate
             * from session status.
             */
            CASE
  WHEN op.status = 'ONLINE' THEN true
  ELSE false
END AS online,

CASE
  WHEN op.status = 'BUSY' THEN true
  ELSE false
END AS busy

          FROM officer_profiles o

          JOIN users u
            ON u.id = o.user_id

          JOIN officer_jurisdictions oj
            ON oj.officer_id = o.id

          LEFT JOIN officer_presence op
            ON op.officer_id = o.id

          WHERE
            oj.jurisdiction_id = $1

            AND oj.ended_at IS NULL

            AND o.active = true

            AND u.active = true

            AND o.verification_status =
              'VERIFIED'

          ORDER BY
            online DESC,
            busy ASC,
            u.display_name ASC
          `,
          [jurisdictionId]
        );

      response.json({
        officers:
          result.rows.map(
            (row) => ({
              id:
                row.id,

              name:
                row.display_name,

              role:
                row.designation,

              /*
               * This field comes from
               * authorized backend records.
               */
              verified:
                row.verification_status ===
                'VERIFIED',

              online:
                Boolean(row.online),

              busy:
                Boolean(row.busy)
            })
          )
      });

    } catch (error) {
      next(error);
    }
  }
);


/* ============================================================
   CREATE CITIZEN COMMUNICATION SESSION
   ============================================================ */

app.post(
  '/api/sessions',
  async (
    request,
    response,
    next
  ) => {

    try {

      const parsed =
        createSessionSchema.safeParse(
          request.body
        );

      if (!parsed.success) {
        return response
          .status(400)
          .json({
            error:
              'Invalid session request.'
          });
      }

      const {
        officerId,
        jurisdictionId,
        emergencyNoticeAcknowledged
      } = parsed.data;

      if (
        !emergencyNoticeAcknowledged
      ) {
        return response
          .status(400)
          .json({
            error:
              'Emergency notice acknowledgement is required.'
          });
      }

      /*
       * Verify that the selected officer is
       * actually authorized for this jurisdiction.
       */
      const officerResult =
        await pool.query(
          `
          SELECT
            o.id,
            u.display_name,
            o.designation,
            o.verification_status,
            o.active AS officer_active,
            u.active AS user_active

          FROM officer_profiles o

          JOIN users u
            ON u.id = o.user_id

          JOIN officer_jurisdictions oj
            ON oj.officer_id = o.id

          WHERE
            o.id = $1

            AND oj.jurisdiction_id = $2

            AND oj.ended_at IS NULL

            AND o.active = true

            AND u.active = true

            AND o.verification_status =
              'VERIFIED'

          LIMIT 1
          `,
          [
            officerId,
            jurisdictionId
          ]
        );

      if (!officerResult.rowCount) {
        return response
          .status(403)
          .json({
            error:
              'Selected officer is not authorized for this jurisdiction.'
          });
      }

      const officer =
        officerResult.rows[0];

      /*
       * Generate a cryptographically random
       * bearer token for this citizen session.
       *
       * Only its SHA-256 hash is stored in DB.
       */
      const accessToken =
        generateSessionToken();

      const accessTokenHash =
        hashSessionToken(
          accessToken
        );

      /*
       * Session remains OPEN until explicitly
       * closed by either participant.
       *
       * expires_at is intentionally NULL.
       */
      const sessionResult =
        await pool.query(
          `
          INSERT INTO communication_sessions (
            officer_id,
            jurisdiction_id,
            status,
            urgency,
            access_token_hash,
            expires_at
          )

          VALUES (
            $1,
            $2,
            'OPEN',
            'NORMAL',
            $3,
            NULL
          )

          RETURNING
            id,
            officer_id,
            jurisdiction_id,
            status,
            urgency,
            created_at,
            expires_at
          `,
          [
            officerId,
            jurisdictionId,
            accessTokenHash
          ]
        );

      const session =
        sessionResult.rows[0];


      /* ========================================================
         AUDIT
         ======================================================== */

      await pool.query(
        `
        INSERT INTO audit_events (
          actor_user_id,
          action,
          target_type,
          target_id,
          jurisdiction_id,
          metadata
        )

        VALUES (
          NULL,
          'SESSION_CREATED',
          'communication_session',
          $1,
          $2,
          $3
        )
        `,
        [
          session.id,
          jurisdictionId,
          JSON.stringify({
            officerId,
            emergencyNoticeAcknowledged:
              true
          })
        ]
      );


      /* ========================================================
         RESPONSE
         ======================================================== */

      response
        .status(201)
        .json({
          session: {
            id:
              session.id,

            officerId:
              session.officer_id,

            jurisdictionId:
              session.jurisdiction_id,

            status:
              session.status,

            urgency:
              session.urgency,

            createdAt:
              session.created_at,

            /*
             * No automatic expiry.
             */
            expiresAt:
              null,

            officer: {
              id:
                officer.id,

              name:
                officer.display_name,

              role:
                officer.designation,

              verified:
                officer.verification_status ===
                'VERIFIED'
            },

            /*
             * Returned ONLY once during
             * session creation.
             */
            accessToken
          }
        });

    } catch (error) {
      next(error);
    }
  }
);


/* ============================================================
   GET CITIZEN SESSION DETAILS
   ============================================================ */

app.get(
  '/api/sessions/me',
  requireSession,
  async (
    request,
    response,
    next
  ) => {

    try {

      const result =
        await pool.query(
          `
          SELECT
            s.id,
            s.officer_id,
            s.jurisdiction_id,
            s.status,
            s.urgency,
            s.created_at,
            s.expires_at,
            s.closed_at,

            u.display_name
              AS officer_name,

            o.designation
              AS officer_designation,

            o.verification_status
              AS officer_verification

          FROM communication_sessions s

JOIN officer_profiles o
  ON o.id = s.officer_id

          JOIN users u
            ON u.id = o.user_id

          WHERE
            s.id = $1

          LIMIT 1
          `,
          [
            request.session.id
          ]
        );

      if (!result.rowCount) {
        return response
          .status(404)
          .json({
            error:
              'Session not found.'
          });
      }

      const session =
        result.rows[0];

      response.json({
        session: {
          id:
            session.id,

          officerId:
            session.officer_id,

          jurisdictionId:
            session.jurisdiction_id,

          status:
            session.status,

          urgency:
            session.urgency,

          createdAt:
            session.created_at,

          expiresAt:
            null,

          closedAt:
            session.closed_at,

          officer: {
            id:
              session.officer_id,

            name:
              session.officer_name,

            role:
              session.officer_designation,

            verified:
              session.officer_verification ===
              'VERIFIED'
          }
        }
      });

    } catch (error) {
      next(error);
    }
  }
);


/* ============================================================
   CITIZEN SEND TEXT MESSAGE
   ============================================================ */

app.post(
  '/api/sessions/me/messages',
  requireSession,
  async (
    request,
    response,
    next
  ) => {

    try {

      const parsed =
        messageSchema.safeParse(
          request.body
        );

      if (!parsed.success) {
        return response
          .status(400)
          .json({
            error:
              'Invalid message.'
          });
      }

      const {
        type,
        body
      } = parsed.data;

      const result =
        await pool.query(
          `
          INSERT INTO messages (
            session_id,
            sender_type,
            sender_officer_id,
            message_type,
            body
          )

          VALUES (
            $1,
            'CITIZEN',
            NULL,
            $2,
            $3
          )

          RETURNING
            id,
            session_id,
            sender_type,
            message_type,
            body,
            created_at
          `,
          [
            request.session.id,
            type,
            body
          ]
        );

      const message =
        result.rows[0];

      /*
       * Broadcast in realtime if the
       * officer is connected.
       */
      if (
        global.io &&
        request.session.id
      ) {
        global.io
          .to(
            `session:${request.session.id}`
          )
          .emit(
            'message:new',
            {
              id:
                message.id,

              sessionId:
                message.session_id,

              senderType:
                message.sender_type,

              type:
                message.message_type,

              body:
                message.body,

              createdAt:
                message.created_at
            }
          );
      }

      response
        .status(201)
        .json({
          message: {
            id:
              message.id,

            sessionId:
              message.session_id,

            senderType:
              message.sender_type,

            type:
              message.message_type,

            body:
              message.body,

            createdAt:
              message.created_at
          }
        });

    } catch (error) {
      next(error);
    }
  }
);


/* ============================================================
   CITIZEN SEND TEXT MESSAGE BY SESSION ID
   ============================================================ */

app.post(
  '/api/sessions/:sessionId/messages',
  requireSession,
  async (
    request,
    response,
    next
  ) => {

    try {

      const sessionId =
        uuidSchema.safeParse(
          request.params.sessionId
        );

      if (!sessionId.success) {
        return response
          .status(400)
          .json({
            error:
              'Invalid session ID.'
          });
      }

      if (
        request.session.id !==
        sessionId.data
      ) {
        return response
          .status(403)
          .json({
            error:
              'Session access denied.'
          });
      }

      const parsed =
        messageSchema.safeParse(
          request.body
        );

      if (!parsed.success) {
        return response
          .status(400)
          .json({
            error:
              'Invalid message.'
          });
      }

      const {
        type,
        body
      } = parsed.data;

      const result =
        await pool.query(
          `
          INSERT INTO messages (
            session_id,
            sender_type,
            sender_officer_id,
            message_type,
            body
          )

          VALUES (
            $1,
            'CITIZEN',
            NULL,
            $2,
            $3
          )

          RETURNING
            id,
            session_id,
            sender_type,
            message_type,
            body,
            created_at
          `,
          [
            request.session.id,
            type,
            body
          ]
        );

      const message =
        result.rows[0];

      if (
        global.io &&
        request.session.id
      ) {
        global.io
          .to(
            `session:${request.session.id}`
          )
          .emit(
            'message:new',
            {
              id:
                message.id,

              sessionId:
                message.session_id,

              senderType:
                message.sender_type,

              type:
                message.message_type,

              body:
                message.body,

              createdAt:
                message.created_at
            }
          );
      }

      return response
        .status(201)
        .json({
          message: {
            id:
              message.id,

            sessionId:
              message.session_id,

            senderType:
              message.sender_type,

            type:
              message.message_type,

            body:
              message.body,

            createdAt:
              message.created_at
          }
        });

    } catch (error) {
      next(error);
    }
  }
);

/* ============================================================
   OFFICER SEND TEXT MESSAGE
   ============================================================ */

app.post(
  '/api/officer/sessions/:sessionId/messages',
  requireOfficer,
  async (
    request,
    response,
    next
  ) => {

    try {

      const sessionId =
        request.params.sessionId;

      const parsedSessionId =
        uuidSchema.safeParse(
          sessionId
        );

      if (!parsedSessionId.success) {
        return response
          .status(400)
          .json({
            error:
              'Invalid session ID.'
          });
      }

      const parsed =
        messageSchema.safeParse(
          request.body
        );

      if (!parsed.success) {
        return response
          .status(400)
          .json({
            error:
              'Invalid message.'
          });
      }

      const {
        type,
        body
      } = parsed.data;


      /*
       * The officer can send only to:
       *
       * 1. an OPEN session
       * 2. assigned to that officer
       * 3. within an active jurisdiction assignment
       */
      const sessionResult =
        await pool.query(
          `
          SELECT
            s.id,
            s.status,
            s.officer_id,
            s.jurisdiction_id

          FROM communication_sessions s

          JOIN officer_jurisdictions oj
            ON oj.officer_id =
               s.officer_id

            AND oj.jurisdiction_id =
                s.jurisdiction_id

            AND oj.ended_at IS NULL

          WHERE
            s.id = $1

            AND s.officer_id = $2

            AND s.status = 'OPEN'

          LIMIT 1
          `,
          [
            sessionId,
            request.officer.officer_id
          ]
        );

      if (!sessionResult.rowCount) {
        return response
          .status(403)
          .json({
            error:
              'Session is not available to this officer.'
          });
      }

      const session =
        sessionResult.rows[0];

      const messageResult =
        await pool.query(
          `
          INSERT INTO messages (
            session_id,
            sender_type,
            sender_officer_id,
            message_type,
            body
          )

          VALUES (
            $1,
            'OFFICER',
            $2,
            $3,
            $4
          )

          RETURNING
            id,
            session_id,
            sender_type,
            message_type,
            body,
            created_at
          `,
          [
            session.id,
            request.officer.officer_id,
            type,
            body
          ]
        );

      const message =
        messageResult.rows[0];


      /* ========================================================
         REALTIME DELIVERY
         ======================================================== */

      if (
        global.io
      ) {
        global.io
          .to(
            `session:${session.id}`
          )
          .emit(
            'message:new',
            {
              id:
                message.id,

              sessionId:
                message.session_id,

              senderType:
                message.sender_type,

              type:
                message.message_type,

              body:
                message.body,

              createdAt:
                message.created_at
            }
          );
      }


      response
        .status(201)
        .json({
          message: {
            id:
              message.id,

            sessionId:
              message.session_id,

            senderType:
              message.sender_type,

            type:
              message.message_type,

            body:
              message.body,

            createdAt:
              message.created_at
          }
        });

    } catch (error) {
      next(error);
    }
  }
);


/* ============================================================
   SESSION MESSAGE HISTORY
   ============================================================ */

app.get(
  '/api/sessions/me/messages',
  requireSession,
  async (
    request,
    response,
    next
  ) => {

    try {

      const result =
        await pool.query(
          `
          SELECT
            m.id,
            m.session_id,
            m.sender_type,
            m.message_type,
            m.body,
            m.created_at

          FROM messages m

          WHERE
            m.session_id = $1

          ORDER BY
            m.created_at ASC
          `,
          [
            request.session.id
          ]
        );

      response.json({
        messages:
          result.rows.map(
            (message) => ({
              id:
                message.id,

              sessionId:
                message.session_id,

              senderType:
                message.sender_type,

              type:
                message.message_type,

              body:
                message.body,

              createdAt:
                message.created_at
            })
          )
      });

    } catch (error) {
      next(error);
    }
  }
);


/* ============================================================
   OFFICER SESSION MESSAGE HISTORY
   ============================================================ */

app.get(
  '/api/officer/sessions/:sessionId/messages',
  requireOfficer,
  async (
    request,
    response,
    next
  ) => {

    try {

      const sessionId =
        request.params.sessionId;

      const parsed =
        uuidSchema.safeParse(
          sessionId
        );

      if (!parsed.success) {
        return response
          .status(400)
          .json({
            error:
              'Invalid session ID.'
          });
      }

      const accessResult =
        await pool.query(
          `
          SELECT
            s.id

          FROM communication_sessions s

          JOIN officer_jurisdictions oj
            ON oj.officer_id =
               s.officer_id

            AND oj.jurisdiction_id =
                s.jurisdiction_id

            AND oj.ended_at IS NULL

          WHERE
            s.id = $1

            AND s.officer_id = $2

          LIMIT 1
          `,
          [
            sessionId,
            request.officer.officer_id
          ]
        );

      if (!accessResult.rowCount) {
        return response
          .status(403)
          .json({
            error:
              'Session is not available to this officer.'
          });
      }

 const result =
  await pool.query(
    `
    SELECT
      m.id,
      m.session_id,
      m.sender_type,
      m.message_type,
      m.body,
      m.created_at,

      a.id AS attachment_id,
      a.original_filename AS attachment_filename,
      a.detected_mime_type AS attachment_mime_type,
      a.declared_mime_type AS attachment_declared_mime_type,
      a.size_bytes AS attachment_size,
      a.scan_status AS attachment_scan_status,
      a.storage_status AS attachment_storage_status

    FROM messages m

    LEFT JOIN attachments a
      ON a.message_id = m.id

    WHERE
      m.session_id = $1

    ORDER BY
      m.created_at ASC
    `,
    [sessionId]
  );
      response.json({
messages:
  result.rows.map(
    (message) => ({

      id:
        message.id,

      sessionId:
        message.session_id,

      senderType:
        message.sender_type,

      type:
        message.message_type,

      body:
        message.body,

      createdAt:
        message.created_at,

      attachment:
        message.attachment_id
          ? {
              id:
                message.attachment_id,

              originalFilename:
                message.attachment_filename,

              mimeType:
                message.attachment_mime_type ||
                message.attachment_declared_mime_type,

              sizeBytes:
                message.attachment_size,

              scanStatus:
                message.attachment_scan_status,

              storageStatus:
                message.attachment_storage_status
            }
          : null
    })
  )
      });

    } catch (error) {
      next(error);
    }
  }
);

/* ============================================================
   CITIZEN ATTACHMENTS
   ============================================================ */

app.post(
  '/api/sessions/:sessionId/attachments',
  requireSession,
  upload.single('file'),
  async (request, response, next) => {
    try {
      const sessionId = uuidSchema.safeParse(
        request.params.sessionId
      );

      if (!sessionId.success) {
        return response.status(400).json({
          error: 'Invalid session ID.'
        });
      }

      if (request.session.id !== sessionId.data) {
        return response.status(403).json({
          error: 'Session access denied.'
        });
      }

      if (!request.file) {
        return response.status(400).json({
          error: 'A file is required.'
        });
      }

      const allowedMimeTypes = new Set([
        'image/jpeg',
        'image/png',
        'image/webp',
        'video/mp4',
        'video/webm',
        'audio/mpeg',
        'audio/mp4',
        'audio/wav',
        'audio/webm',
        'application/pdf',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'text/plain'
      ]);

      const declaredMimeType = String(
        request.file.mimetype || ''
      ).toLowerCase();

      if (!allowedMimeTypes.has(declaredMimeType)) {
        return response.status(415).json({
          error: 'Unsupported file type.'
        });
      }

      const { fileTypeFromBuffer } =
        await fileTypePromise;

      const detectedFileType =
        await fileTypeFromBuffer(
          request.file.buffer
        );

      const detectedMimeType =
        detectedFileType?.mime || null;

      /*
       * Plain text does not have a reliable
       * file signature, so validate its encoding
       * and reject binary-looking content.
       */
      if (
        declaredMimeType === 'text/plain'
      ) {
        const decoder =
          new TextDecoder('utf-8', {
            fatal: true
          });

        try {
          decoder.decode(
            request.file.buffer
          );
        } catch {
          return response.status(415).json({
            error:
              'The uploaded text file is not valid UTF-8.'
          });
        }

        if (
          request.file.buffer.includes(0)
        ) {
          return response.status(415).json({
            error:
              'The uploaded text file contains binary data.'
          });
        }
      } else {
        const compatibleWebm =
          declaredMimeType ===
            'audio/webm' &&
          detectedMimeType ===
            'video/webm';

        if (
          !detectedMimeType ||
          (
            detectedMimeType !==
              declaredMimeType &&
            !compatibleWebm
          )
        ) {
          return response.status(415).json({
            error:
              'The file contents do not match the declared file type.'
          });
        }
      }

      const attachmentId =
        crypto.randomUUID();

      const safeFilename =
        path
          .basename(
            request.file.originalname
          )
          .replace(
            /[^a-zA-Z0-9._-]/g,
            '_'
          )
          .slice(0, 180);

      const sha256 =
        crypto
          .createHash('sha256')
          .update(
            request.file.buffer
          )
          .digest('hex');

      const storageKey =
        `sessions/${sessionId.data}/${attachmentId}-${safeFilename}`;

      /*
       * Private storage only.
       * The file is never exposed directly
       * through a public static directory.
       */
      await localStorage.put(
        storageKey,
        request.file.buffer
      );

      let client;

      try {
        client =
          await pool.connect();

        await client.query(
          'BEGIN'
        );

        const messageResult =
          await client.query(
            `
            INSERT INTO messages (
              session_id,
              sender_type,
              message_type,
              body
            )
            VALUES (
              $1,
              'CITIZEN',
              'FILE',
              $2
            )
            RETURNING
              id,
              session_id,
              sender_type,
              message_type,
              body,
              created_at
            `,
            [
              sessionId.data,
              `Attachment: ${safeFilename}`
            ]
          );

        const message =
          messageResult.rows[0];

        await client.query(
          `
          INSERT INTO attachments (
            id,
            message_id,
            storage_key,
            original_filename,
            detected_mime_type,
            declared_mime_type,
            size_bytes,
            sha256,
            scan_status,
            storage_status
          )
          VALUES (
            $1,
            $2,
            $3,
            $4,
            $5,
            $6,
            $7,
            $8,
            'PENDING',
            'STORED'
          )
          `,
          [
            attachmentId,
            message.id,
            storageKey,
            request.file.originalname,
            detectedMimeType,
            declaredMimeType,
            request.file.size,
            sha256
          ]
        );

        await client.query(
          `
          INSERT INTO audit_events (
            actor_user_id,
            action,
            target_type,
            target_id,
            jurisdiction_id,
            metadata
          )
          VALUES (
            NULL,
            'CITIZEN_ATTACHMENT_UPLOADED',
            'ATTACHMENT',
            $1,
            $2,
            $3::jsonb
          )
          `,
          [
            attachmentId,
            request.session.jurisdiction_id,
            JSON.stringify({
              filename:
                safeFilename,

              sizeBytes:
                request.file.size,

              declaredMimeType:
                declaredMimeType,

              detectedMimeType:
                detectedMimeType
            })
          ]
        );

        await client.query(
          'COMMIT'
        );

      } catch (transactionError) {

        if (client) {
          try {
            await client.query(
              'ROLLBACK'
            );
          } catch {}
        }

        throw transactionError;

      } finally {

        if (client) {
          client.release();
        }
      }


      /* ========================================================
         ASYNCHRONOUS MALWARE SCAN
         ======================================================== */

      const scanner =
        require(
          './security/attachment-scanner'
        );

      const scanSessionId =
        sessionId.data;

      const scanJurisdictionId =
        request.session.jurisdiction_id;

      setImmediate(
        async () => {
          try {

            /*
             * Atomically claim the attachment.
             *
             * This prevents multiple scanner workers
             * from scanning the same attachment.
             */
            const claimResult =
              await pool.query(
                `
                UPDATE attachments

                SET
                  scan_status = 'SCANNING'

                WHERE
                  id = $1
                  AND scan_status = 'PENDING'

                RETURNING id
                `,
                [attachmentId]
              );

            if (!claimResult.rowCount) {
              return;
            }

            io
              .to(
                `session:${scanSessionId}`
              )
              .emit(
                'attachment:scan-status',
                {
                  attachmentId,
                  status:
                    'SCANNING'
                }
              );


            const scanResult =
              await scanner.scan({
                storageKey
              });

            const finalStatus =
              scanResult?.status ||
              'ERROR';

            if (
              ![
                'CLEAN',
                'INFECTED',
                'REJECTED',
                'ERROR'
              ].includes(
                finalStatus
              )
            ) {
              throw new Error(
                'Scanner returned an invalid status.'
              );
            }


            /* ==================================================
               UNSAFE FILE
               ================================================== */

            if (
              [
                'INFECTED',
                'REJECTED'
              ].includes(
                finalStatus
              )
            ) {
              try {
                await localStorage.remove(
                  storageKey
                );
              } catch (
                removeError
              ) {
                console.error(
                  `Failed to remove unsafe attachment ${attachmentId}:`,
                  removeError.message
                );
              }

              await pool.query(
                `
                UPDATE attachments

                SET
                  storage_status =
                    'DELETED'

                WHERE
                  id = $1
                `,
                [attachmentId]
              );
            }


            /* ==================================================
               SAVE SCAN RESULT
               ================================================== */

            await pool.query(
              `
              UPDATE attachments

              SET
                scan_status = $1,

                scanned_at =
                  CASE
                    WHEN $1 IN (
                      'CLEAN',
                      'INFECTED',
                      'REJECTED'
                    )
                    THEN now()
                    ELSE scanned_at
                  END

              WHERE
                id = $2
              `,
              [
                finalStatus,
                attachmentId
              ]
            );


            /* ==================================================
               AUDIT SCAN
               ================================================== */

            await pool.query(
              `
              INSERT INTO audit_events (
                actor_user_id,
                action,
                target_type,
                target_id,
                jurisdiction_id,
                metadata
              )
              VALUES (
                NULL,
                'ATTACHMENT_SCAN_COMPLETED',
                'ATTACHMENT',
                $1,
                $2,
                $3::jsonb
              )
              `,
              [
                attachmentId,
                scanJurisdictionId,
                JSON.stringify({
                  scanStatus:
                    finalStatus,

                  scanner:
                    process.env
                      .ATTACHMENT_SCANNER ||
                    'disabled',

                  reason:
                    scanResult?.reason ||
                    null
                })
              ]
            );


            /* ==================================================
               REALTIME SCAN RESULT
               ================================================== */

            io
              .to(
                `session:${scanSessionId}`
              )
              .emit(
                'attachment:scan-status',
                {
                  attachmentId,

                  status:
                    finalStatus,

                  reason:
                    scanResult?.reason ||
                    null
                }
              );

          } catch (scanError) {

            console.error(
              `Attachment scan failed for ${attachmentId}:`,
              scanError.message
            );

            /*
             * On scanner failure, do NOT leave
             * the file available.
             */
            try {

              await localStorage.remove(
                storageKey
              );

              await pool.query(
                `
                UPDATE attachments

                SET
                  storage_status =
                    'DELETED'

                WHERE
                  id = $1
                `,
                [attachmentId]
              );

            } catch (
              removeError
            ) {

              console.error(
                `Failed to remove attachment ${attachmentId} after scan error:`,
                removeError.message
              );
            }


            await pool.query(
              `
              UPDATE attachments

              SET
                scan_status = 'ERROR'

              WHERE
                id = $1
              `,
              [attachmentId]
            );


            await pool.query(
              `
              INSERT INTO audit_events (
                actor_user_id,
                action,
                target_type,
                target_id,
                jurisdiction_id,
                metadata
              )
              VALUES (
                NULL,
                'ATTACHMENT_SCAN_ERROR',
                'ATTACHMENT',
                $1,
                $2,
                $3::jsonb
              )
              `,
              [
                attachmentId,
                request.session.jurisdiction_id,
                JSON.stringify({
                  error:
                    scanError.message,

                  scanner:
                    process.env
                      .ATTACHMENT_SCANNER ||
                    'disabled'
                })
              ]
            );


            io
              .to(
                `session:${sessionId.data}`
              )
              .emit(
                'attachment:scan-status',
                {
                  attachmentId,

                  status:
                    'ERROR',

                  reason:
                    'Attachment security scanning failed.'
                }
              );
          }
        }
      );


      /* ========================================================
         REALTIME FILE MESSAGE
         ======================================================== */

const messageResult = await pool.query(
  `
  SELECT
    m.id,
    m.body,
    m.created_at,

    a.id AS attachment_id,
    a.original_filename,
    a.detected_mime_type,
    a.declared_mime_type,
    a.size_bytes,
    a.scan_status,
    a.storage_status

  FROM messages m

  JOIN attachments a
    ON a.message_id = m.id

  WHERE a.id = $1

  LIMIT 1
  `,
  [attachmentId]
);

const message = messageResult.rows[0];

const realtimeMessage = {
  id: message.id,

  sessionId: sessionId.data,

  senderType: 'CITIZEN',

  type: 'FILE',

  body: message.body,

  createdAt: message.created_at,

  attachment: {
    id: message.attachment_id,

    originalFilename:
      message.original_filename,

    mimeType:
      message.detected_mime_type ||
      message.declared_mime_type,

    sizeBytes:
      message.size_bytes,

    scanStatus:
      message.scan_status,

    storageStatus:
      message.storage_status
  }
};
      io
        .to(
          `session:${sessionId.data}`
        )
        .emit(
          'message:new',
          realtimeMessage
        );


      return response
        .status(201)
        .json({
          message:
            realtimeMessage,

          attachment: {
            id:
              attachmentId,

            originalFilename:
              request.file
                .originalname,

            sizeBytes:
              request.file.size,

            declaredMimeType:
              declaredMimeType,

            detectedMimeType:
              detectedMimeType,

            scanStatus:
              'PENDING',

            storageStatus:
              'STORED'
          }
        });

    } catch (error) {

      /*
       * If database insertion or any later
       * synchronous step fails, remove the
       * privately stored file.
       */
      try {
        if (
          typeof storageKey !==
          'undefined'
        ) {
          await localStorage.remove(
            storageKey
          );
        }
      } catch {}

      next(error);
    }
  }
);


/* ============================================================
   OFFICER SECURE ATTACHMENT RETRIEVAL
   ============================================================ */

app.get(
  '/api/officer/attachments/:attachmentId',
  requireOfficer,
  async (
    request,
    response,
    next
  ) => {

    try {

      const attachmentId =
        uuidSchema.safeParse(
          request.params.attachmentId
        );

      if (!attachmentId.success) {
        return response
          .status(400)
          .json({
            error:
              'Invalid attachment ID.'
          });
      }

      const result =
        await pool.query(
          `
          SELECT
            a.id,
            a.storage_key,
            a.original_filename,
            a.detected_mime_type,
            a.declared_mime_type,
            a.scan_status,
            a.storage_status,

            m.session_id,

            s.jurisdiction_id

          FROM attachments a

          JOIN messages m
            ON m.id = a.message_id

          JOIN communication_sessions s
            ON s.id = m.session_id

          JOIN officer_jurisdictions oj
            ON oj.jurisdiction_id =
               s.jurisdiction_id

          WHERE
            a.id = $1

            AND s.officer_id = $2

            AND oj.officer_id = $2

            AND oj.ended_at IS NULL

          LIMIT 1
          `,
          [
            attachmentId.data,
            request.officer.officer_id
          ]
        );

      if (!result.rowCount) {
        return response
          .status(404)
          .json({
            error:
              'Attachment not found.'
          });
      }

      const attachment =
        result.rows[0];


      if (
        attachment.storage_status !==
        'STORED'
      ) {
        return response
          .status(410)
          .json({
            error:
              'Attachment is no longer available.'
          });
      }


      /*
       * SECURITY RULE:
       *
       * Never serve an attachment unless
       * the scanner explicitly marked it CLEAN.
       */
      if (
        attachment.scan_status !==
        'CLEAN'
      ) {
        return response
          .status(423)
          .json({
            error:
              'Attachment is not available until security scanning is complete.',

            scanStatus:
              attachment.scan_status
          });
      }


      const fileBuffer =
        await localStorage.get(
          attachment.storage_key
        );

      const contentType =
        attachment.detected_mime_type ||
        attachment.declared_mime_type ||
        'application/octet-stream';


      response.setHeader(
        'Content-Type',
        contentType
      );

      response.setHeader(
        'Content-Length',
        String(
          fileBuffer.length
        )
      );

      response.setHeader(
        'Content-Disposition',
        `inline; filename="${String(
          attachment.original_filename ||
          'attachment'
        ).replace(
          /["\\\r\n]/g,
          '_'
        )}"`
      );

      response.setHeader(
        'X-Content-Type-Options',
        'nosniff'
      );

      return response
        .status(200)
        .send(fileBuffer);

    } catch (error) {
      next(error);
    }
  }
);


/* ============================================================
   CITIZEN SECURE ATTACHMENT RETRIEVAL
   ============================================================ */

app.get(
  '/api/attachments/:attachmentId',
  requireSession,
  async (
    request,
    response,
    next
  ) => {

    try {

      const attachmentId =
        uuidSchema.safeParse(
          request.params.attachmentId
        );

      if (!attachmentId.success) {
        return response
          .status(400)
          .json({
            error:
              'Invalid attachment ID.'
          });
      }

      const result =
        await pool.query(
          `
          SELECT
            a.id,
            a.message_id,
            a.storage_key,
            a.original_filename,
            a.detected_mime_type,
            a.declared_mime_type,
            a.size_bytes,
            a.scan_status,
            a.storage_status,

            m.session_id

          FROM attachments a

          JOIN messages m
            ON m.id = a.message_id

          WHERE
            a.id = $1

            AND m.session_id = $2

          LIMIT 1
          `,
          [
            attachmentId.data,
            request.session.id
          ]
        );

      if (!result.rowCount) {
        return response
          .status(404)
          .json({
            error:
              'Attachment not found.'
          });
      }

      const attachment =
        result.rows[0];


      if (
        attachment.storage_status !==
        'STORED'
      ) {
        return response
          .status(410)
          .json({
            error:
              'Attachment is no longer available.'
          });
      }


      /*
       * Attachment is served only after
       * an explicit CLEAN verdict.
       */
      if (
        attachment.scan_status !==
        'CLEAN'
      ) {
        return response
          .status(423)
          .json({
            error:
              'Attachment is not available until security scanning is complete.',

            scanStatus:
              attachment.scan_status
          });
      }


      const fileBuffer =
        await localStorage.get(
          attachment.storage_key
        );

      const contentType =
        attachment.detected_mime_type ||
        attachment.declared_mime_type ||
        'application/octet-stream';


      response.setHeader(
        'Content-Type',
        contentType
      );

      response.setHeader(
        'Content-Length',
        String(
          fileBuffer.length
        )
      );

      response.setHeader(
        'Content-Disposition',
        `attachment; filename="${String(
          attachment.original_filename ||
          'attachment'
        ).replace(
          /["\\\r\n]/g,
          '_'
        )}"`
      );

      response.setHeader(
        'X-Content-Type-Options',
        'nosniff'
      );

      return response
        .status(200)
        .send(fileBuffer);

    } catch (error) {
      next(error);
    }
  }
);


/* ============================================================
   CITIZEN SESSION MESSAGE HISTORY
   ============================================================ */

app.get(
  '/api/sessions/:sessionId/messages',
  requireSession,
  async (
    request,
    response,
    next
  ) => {

    try {

      const sessionId =
        uuidSchema.safeParse(
          request.params.sessionId
        );

      if (!sessionId.success) {
        return response
          .status(400)
          .json({
            error:
              'Invalid session ID.'
          });
      }

      if (
        request.session.id !==
        sessionId.data
      ) {
        return response
          .status(403)
          .json({
            error:
              'Session access denied.'
          });
      }

      const result = await pool.query(
  `
  SELECT
    m.id,
    m.sender_type,
    m.sender_officer_id,
    m.message_type,
    m.body,
    m.created_at,

    a.id AS attachment_id,
    a.original_filename AS attachment_filename,
    a.detected_mime_type AS attachment_mime_type,
    a.declared_mime_type AS attachment_declared_mime_type,
    a.size_bytes AS attachment_size,
    a.scan_status AS attachment_scan_status,
    a.storage_status AS attachment_storage_status

  FROM messages m

  LEFT JOIN attachments a
    ON a.message_id = m.id

  WHERE
    m.session_id = $1

  ORDER BY
    m.created_at ASC
  `,
  [request.session.id]
);

response.json({
  session: {
    id: request.session.id,
    status: request.session.status
  },

  messages: result.rows.map(
    (message) => ({
      id: message.id,

      senderType:
        message.sender_type,

      senderOfficerId:
        message.sender_officer_id,

      type:
        message.message_type,

      body:
        message.body,

      createdAt:
        message.created_at,

      attachment:
        message.attachment_id
          ? {
              id:
                message.attachment_id,

              originalFilename:
                message.attachment_filename,

              mimeType:
                message.attachment_mime_type ||
                message.attachment_declared_mime_type,

              sizeBytes:
                message.attachment_size,

              scanStatus:
                message.attachment_scan_status,

              storageStatus:
                message.attachment_storage_status
            }
          : null
    })
  )
});

    } catch (error) {
      next(error);
    }
  }
);


/* ============================================================
   CITIZEN CLOSE SESSION
   ============================================================ */

app.post(
  '/api/sessions/:sessionId/close',
  requireSession,
  async (
    request,
    response,
    next
  ) => {

    try {

      const sessionId =
        uuidSchema.safeParse(
          request.params.sessionId
        );

      if (!sessionId.success) {
        return response
          .status(400)
          .json({
            error:
              'Invalid session ID.'
          });
      }

      if (
        request.session.id !==
        sessionId.data
      ) {
        return response
          .status(403)
          .json({
            error:
              'Session access denied.'
          });
      }


      /*
       * Idempotent close:
       *
       * If somebody already closed the session,
       * this simply leaves it CLOSED.
       */
      const closeResult =
        await pool.query(
          `
          UPDATE communication_sessions

          SET
            status = 'CLOSED',
            closed_at = COALESCE(
              closed_at,
              now()
            )

          WHERE
            id = $1
            AND status = 'OPEN'

          RETURNING
            id,
            status,
            closed_at
          `,
          [
            request.session.id
          ]
        );


      /*
       * Audit only an actual transition
       * from OPEN -> CLOSED.
       */
      if (
        closeResult.rowCount
      ) {

        await pool.query(
          `
          INSERT INTO audit_events (
            actor_user_id,
            action,
            target_type,
            target_id,
            jurisdiction_id,
            metadata
          )
          VALUES (
            NULL,
            'CITIZEN_SESSION_CLOSED',
            'communication_session',
            $1,
            $2,
            $3::jsonb
          )
          `,
          [
            request.session.id,
            request.session.jurisdiction_id,
            JSON.stringify({
              closedBy:
                'CITIZEN'
            })
          ]
        );


        /*
         * Tell every connected participant
         * immediately.
         */
        io
          .to(
            `session:${request.session.id}`
          )
          .emit(
            'session:updated',
            {
              sessionId:
                request.session.id,

              status:
                'CLOSED',

              closedBy:
                'CITIZEN'
            }
          );
      }


      response.json({
        ok: true,

        session: {
          id:
            request.session.id,

          status:
            'CLOSED'
        }
      });

    } catch (error) {
      next(error);
    }
  }
);


/* ============================================================
   OFFICER CLOSE SESSION
   ============================================================ */

app.post(
  '/api/officer/sessions/:sessionId/close',
  requireOfficer,
  async (
    request,
    response,
    next
  ) => {

    try {

      const sessionId =
        uuidSchema.safeParse(
          request.params.sessionId
        );

      if (!sessionId.success) {
        return response
          .status(400)
          .json({
            error:
              'Invalid session ID.'
          });
      }


      /*
       * Verify that this officer is actually
       * assigned to the requested session.
       */
      const accessResult =
        await pool.query(
          `
          SELECT
            s.id,
            s.status,
            s.jurisdiction_id

          FROM communication_sessions s

          JOIN officer_jurisdictions oj
            ON oj.officer_id =
               s.officer_id

            AND oj.jurisdiction_id =
                s.jurisdiction_id

            AND oj.ended_at IS NULL

          WHERE
            s.id = $1

            AND s.officer_id = $2

          LIMIT 1
          `,
          [
            sessionId.data,
            request.officer.officer_id
          ]
        );

      if (!accessResult.rowCount) {
        return response
          .status(403)
          .json({
            error:
              'Session access denied.'
          });
      }


      const session =
        accessResult.rows[0];


      /*
       * Idempotent close.
       */
      const closeResult =
        await pool.query(
          `
          UPDATE communication_sessions

          SET
            status = 'CLOSED',
            closed_at = COALESCE(
              closed_at,
              now()
            )

          WHERE
            id = $1
            AND status = 'OPEN'

          RETURNING
            id,
            status,
            closed_at
          `,
          [
            session.id
          ]
        );


      if (
        closeResult.rowCount
      ) {

        await pool.query(
          `
          INSERT INTO audit_events (
            actor_user_id,
            action,
            target_type,
            target_id,
            jurisdiction_id,
            metadata
          )
          VALUES (
            $1,
            'OFFICER_SESSION_CLOSED',
            'communication_session',
            $2,
            $3,
            $4::jsonb
          )
          `,
          [
            request.officer.officer_id,
            session.id,
            session.jurisdiction_id,
            JSON.stringify({
              closedBy:
                'OFFICER',

              officerId:
                request.officer.officer_id
            })
          ]
        );


        /*
         * Both citizen and officer receive
         * the same realtime state transition.
         */
        io
          .to(
            `session:${session.id}`
          )
          .emit(
            'session:updated',
            {
              sessionId:
                session.id,

              status:
                'CLOSED',

              closedBy:
                'OFFICER'
            }
          );
      }


      response.json({
        ok: true,

        session: {
          id:
            session.id,

          status:
            'CLOSED'
        }
      });

    } catch (error) {
      next(error);
    }
  }
);
/* ============================================================
   ERROR HANDLER
   ============================================================ */

app.use(
  (
    error,
    _request,
    response,
    _next
  ) => {
    console.error(
      'Unhandled server error:',
      error
    );

    /*
     * Never expose internal error details
     * to the client.
     */
    if (response.headersSent) {
      return;
    }

    response
      .status(500)
      .json({
        error:
          'Unexpected server error.'
      });
  }
);


/* ============================================================
   SERVER STARTUP
   ============================================================ */

const port =
  Number(
    process.env.PORT || 8090
  );


const server =
  app.listen(
    port,
    () => {
      console.log(
        `PoliceConnect listening on port ${port}`
      );
    }
  );


/* ============================================================
   SOCKET.IO
   ============================================================ */

const io =
  new SocketIOServer(
    server,
    {
      cors: {
        origin:
          process.env.ALLOWED_ORIGIN ||
          'http://localhost:8090'
      },

      /*
       * Keep websocket/polling support.
       */
      transports: [
        'websocket',
        'polling'
      ]
    }
  );


/*
 * Make Socket.IO available to the
 * REST endpoints above.
 */
global.io = io;


/* ============================================================
   SOCKET.IO AUTHENTICATION
   ============================================================ */

io.use(
  async (
    socket,
    next
  ) => {

    try {

      const auth =
        socket.handshake.auth ||
        {};


      const sessionToken =
        typeof auth.sessionToken ===
          'string'
          ? auth.sessionToken.trim()
          : '';


      const officerToken =
        typeof auth.officerToken ===
          'string'
          ? auth.officerToken.trim()
          : '';


      /* ======================================================
         CITIZEN SOCKET AUTH
         ====================================================== */

      if (sessionToken) {

        if (
          sessionToken.length < 40
        ) {
          return next(
            new Error(
              'Invalid citizen session.'
            )
          );
        }


        const sessionHash =
          hashSessionToken(
            sessionToken
          );


        const result =
          await pool.query(
            `
            SELECT
              id,
              officer_id,
              jurisdiction_id,
              status,
              expires_at

            FROM communication_sessions

            WHERE
              access_token_hash = $1

            LIMIT 1
            `,
            [
              sessionHash
            ]
          );


        if (!result.rowCount) {
          return next(
            new Error(
              'Invalid citizen session.'
            )
          );
        }


        const session =
          result.rows[0];


        /*
         * IMPORTANT:
         *
         * There is NO expires_at check here.
         *
         * A citizen socket may reconnect after:
         *
         * - browser refresh
         * - temporary internet loss
         * - laptop sleep
         * - mobile/network switch
         * - Socket.IO disconnect
         *
         * Only OPEN/CLOSED controls
         * whether the session is usable.
         */

        if (
          session.status !==
          'OPEN'
        ) {
          return next(
            new Error(
              'Citizen session is closed.'
            )
          );
        }


        socket.authenticatedAs =
          'CITIZEN';

        socket.session =
          session;


        return next();
      }


      /* ======================================================
         OFFICER SOCKET AUTH
         ====================================================== */

      if (officerToken) {

        try {

          const {
            payload
          } =
            await jwtVerify(
              officerToken,
              authSecret,
              {
                algorithms: [
                  'HS256'
                ]
              }
            );


          if (
            typeof payload.sub !==
              'string' ||
            typeof payload.role !==
              'string'
          ) {
            return next(
              new Error(
                'Invalid officer credentials.'
              )
            );
          }


          const result =
            await pool.query(
              `
              SELECT
                u.id,
                u.display_name,
                u.role,
                u.active,

                o.id AS officer_id,
                o.designation,
                o.verification_status,
                o.active AS officer_active

              FROM users u

              JOIN officer_profiles o
                ON o.user_id = u.id

              WHERE
                u.id = $1

                AND u.active = true

                AND o.active = true

                AND o.verification_status =
                  'VERIFIED'

              LIMIT 1
              `,
              [
                payload.sub
              ]
            );


          if (!result.rowCount) {
            return next(
              new Error(
                'Officer account is not authorized.'
              )
            );
          }


          const officer =
            result.rows[0];


          if (
            officer.role !==
            payload.role
          ) {
            return next(
              new Error(
                'Officer role validation failed.'
              )
            );
          }


          socket.authenticatedAs =
            'OFFICER';

          socket.officer =
            officer;


          return next();

        } catch (_error) {

          return next(
            new Error(
              'Invalid officer credentials.'
            )
          );
        }
      }


      return next(
        new Error(
          'Socket authentication is required.'
        )
      );

    } catch (_error) {

      return next(
        new Error(
          'Socket authentication failed.'
        )
      );
    }
  }
);


/* ============================================================
   SOCKET CONNECTION
   ============================================================ */

io.on(
  'connection',
  (socket) => {

    console.log(
      `Socket connected: ${socket.id} (${socket.authenticatedAs})`
    );

        /* ========================================================
       VOICE CALL SIGNALING
       ======================================================== */

    socket.on(
      'call:request',
      ({ sessionId }, callback) => {

        if (
          socket.authenticatedAs !== 'CITIZEN' ||
          !socket.session ||
          socket.session.id !== sessionId
        ) {
          return callback?.({
            ok: false,
            error: 'Unauthorized call request.'
          });
        }

        io
          .to(`session:${sessionId}`)
          .emit(
            'call:request',
            {
              sessionId,
              caller: 'CITIZEN'
            }
          );

        return callback?.({
          ok: true
        });
      }
    );


 socket.on(
  'call:accept',
  async ({ sessionId }, callback) => {

    try {

      if (
        socket.authenticatedAs !== 'OFFICER' ||
        !socket.officer
      ) {
        return callback?.({
          ok: false,
          error: 'Unauthorized call acceptance.'
        });
      }

      if (
        typeof sessionId !== 'string' ||
        !uuidSchema.safeParse(sessionId).success
      ) {
        return callback?.({
          ok: false,
          error: 'Invalid session ID.'
        });
      }

      /*
       * Officer must already be joined to this
       * exact authorized session.
       */
      if (
        !socket.rooms.has(
          `session:${sessionId}`
        )
      ) {
        return callback?.({
          ok: false,
          error: 'Officer is not joined to this session.'
        });
      }

      /*
       * Re-verify that this session actually
       * belongs to this officer and is OPEN.
       */
      const result = await pool.query(
        `
        SELECT
          s.id,
          s.status

        FROM communication_sessions s

        JOIN officer_jurisdictions oj
          ON oj.jurisdiction_id = s.jurisdiction_id
          AND oj.officer_id = s.officer_id
          AND oj.ended_at IS NULL

        WHERE
          s.id = $1
          AND s.officer_id = $2

        LIMIT 1
        `,
        [
          sessionId,
          socket.officer.officer_id
        ]
      );

      if (!result.rowCount) {
        return callback?.({
          ok: false,
          error: 'Session access denied.'
        });
      }

      if (
        result.rows[0].status !== 'OPEN'
      ) {
        return callback?.({
          ok: false,
          error: 'This session is no longer available.'
        });
      }

      socket
        .to(`session:${sessionId}`)
        .emit(
          'call:accept',
          {
            sessionId,
            acceptedBy: 'OFFICER'
          }
        );

      return callback?.({
        ok: true
      });

    } catch (error) {

      console.error(
        'call:accept error:',
        error
      );

      return callback?.({
        ok: false,
        error: 'Unable to accept the voice call.'
      });
    }
  }
);


socket.on(
  'call:reject',
  async ({ sessionId }, callback) => {

    try {

      if (
        socket.authenticatedAs !== 'OFFICER' ||
        !socket.officer
      ) {
        return callback?.({
          ok: false,
          error: 'Unauthorized call rejection.'
        });
      }

      if (
        typeof sessionId !== 'string' ||
        !uuidSchema.safeParse(sessionId).success
      ) {
        return callback?.({
          ok: false,
          error: 'Invalid session ID.'
        });
      }

      /*
       * Officer must be inside the exact
       * authorized session room.
       */
      if (
        !socket.rooms.has(
          `session:${sessionId}`
        )
      ) {
        return callback?.({
          ok: false,
          error: 'Officer is not joined to this session.'
        });
      }

      /*
       * Verify session ownership before
       * notifying the citizen.
       */
      const result = await pool.query(
        `
        SELECT
          s.id,
          s.status

        FROM communication_sessions s

        JOIN officer_jurisdictions oj
          ON oj.jurisdiction_id = s.jurisdiction_id
          AND oj.officer_id = s.officer_id
          AND oj.ended_at IS NULL

        WHERE
          s.id = $1
          AND s.officer_id = $2

        LIMIT 1
        `,
        [
          sessionId,
          socket.officer.officer_id
        ]
      );

      if (!result.rowCount) {
        return callback?.({
          ok: false,
          error: 'Session access denied.'
        });
      }

      if (
        result.rows[0].status !== 'OPEN'
      ) {
        return callback?.({
          ok: false,
          error: 'This session is no longer available.'
        });
      }

      socket
        .to(`session:${sessionId}`)
        .emit(
          'call:reject',
          {
            sessionId,
            rejectedBy: 'OFFICER'
          }
        );

      return callback?.({
        ok: true
      });

    } catch (error) {

      console.error(
        'call:reject error:',
        error
      );

      return callback?.({
        ok: false,
        error: 'Unable to reject the voice call.'
      });
    }
  }
);
    socket.on(
      'call:reject',
      ({ sessionId }, callback) => {

        if (
          socket.authenticatedAs !== 'OFFICER' ||
          !socket.officer
        ) {
          return callback?.({
            ok: false,
            error: 'Unauthorized call rejection.'
          });
        }

        io
          .to(`session:${sessionId}`)
          .emit(
            'call:reject',
            {
              sessionId,
              rejectedBy: 'OFFICER'
            }
          );

        return callback?.({
          ok: true
        });
      }
    );


    socket.on(
      'webrtc:offer',
      ({ sessionId, offer }, callback) => {

        if (
          !socket.rooms.has(
            `session:${sessionId}`
          )
        ) {
          return callback?.({
            ok: false,
            error: 'Not joined to this session.'
          });
        }

        socket
          .to(`session:${sessionId}`)
          .emit(
            'webrtc:offer',
            {
              sessionId,
              offer
            }
          );

        return callback?.({
          ok: true
        });
      }
    );


    socket.on(
      'webrtc:answer',
      ({ sessionId, answer }, callback) => {

        if (
          !socket.rooms.has(
            `session:${sessionId}`
          )
        ) {
          return callback?.({
            ok: false,
            error: 'Not joined to this session.'
          });
        }

        socket
          .to(`session:${sessionId}`)
          .emit(
            'webrtc:answer',
            {
              sessionId,
              answer
            }
          );

        return callback?.({
          ok: true
        });
      }
    );


    socket.on(
      'webrtc:ice-candidate',
      ({ sessionId, candidate }, callback) => {

        if (
          !socket.rooms.has(
            `session:${sessionId}`
          )
        ) {
          return callback?.({
            ok: false,
            error: 'Not joined to this session.'
          });
        }

        socket
          .to(`session:${sessionId}`)
          .emit(
            'webrtc:ice-candidate',
            {
              sessionId,
              candidate
            }
          );

        return callback?.({
          ok: true
        });
      }
    );


    socket.on(
      'call:end',
      ({ sessionId }, callback) => {

        if (
          !socket.rooms.has(
            `session:${sessionId}`
          )
        ) {
          return callback?.({
            ok: false,
            error: 'Not joined to this session.'
          });
        }

        socket
          .to(`session:${sessionId}`)
          .emit(
            'call:end',
            {
              sessionId
            }
          );

        return callback?.({
          ok: true
        });
      }
    );


    /* ========================================================
       JOIN SESSION
       ======================================================== */

    socket.on(
      'join-session',
      async (
        requestedSessionId,
        callback
      ) => {

        try {

          if (
            typeof requestedSessionId !==
              'string' ||
            !uuidSchema
              .safeParse(
                requestedSessionId
              )
              .success
          ) {

            return callback?.({
              ok: false,

              error:
                'Invalid session ID.'
            });
          }


          /* ==================================================
             CITIZEN
             ================================================== */

          if (
            socket.authenticatedAs ===
            'CITIZEN'
          ) {

            /*
             * Citizen may join ONLY
             * their own session room.
             */
            if (
              socket.session.id !==
              requestedSessionId
            ) {

              return callback?.({
                ok: false,

                error:
                  'Session access denied.'
              });
            }


            /*
             * Re-check current session state
             * so a previously connected socket
             * cannot continue using a closed room.
             */
            const sessionResult =
              await pool.query(
                `
                SELECT
                  id,
                  status

                FROM communication_sessions

                WHERE
                  id = $1

                LIMIT 1
                `,
                [
                  requestedSessionId
                ]
              );


            if (
              !sessionResult.rowCount
            ) {

              return callback?.({
                ok: false,

                error:
                  'Session not found.'
              });
            }


            if (
              sessionResult.rows[0]
                .status !==
              'OPEN'
            ) {

              return callback?.({
                ok: false,

                error:
                  'This session is closed.'
              });
            }


            const room =
              `session:${requestedSessionId}`;


            await socket.join(
              room
            );


            return callback?.({
              ok: true,

              room
            });
          }


          /* ==================================================
             OFFICER
             ================================================== */

          if (
            socket.authenticatedAs ===
            'OFFICER'
          ) {

            /*
             * Officer may join only if:
             *
             * - session belongs to officer
             * - jurisdiction assignment is active
             * - session is OPEN
             *
             * No expires_at check.
             */
            const result =
              await pool.query(
                `
                SELECT
                  s.id,
                  s.status,
                  s.jurisdiction_id

                FROM communication_sessions s

                JOIN officer_jurisdictions oj
                  ON oj.jurisdiction_id =
                     s.jurisdiction_id

                  AND oj.officer_id =
                      s.officer_id

                  AND oj.ended_at IS NULL

                WHERE
                  s.id = $1

                  AND s.officer_id = $2

                  AND oj.officer_id = $2

                LIMIT 1
                `,
                [
                  requestedSessionId,
                  socket.officer
                    .officer_id
                ]
              );


            if (
              !result.rowCount
            ) {

              return callback?.({
                ok: false,

                error:
                  'Session access denied.'
              });
            }


            const officerSession =
              result.rows[0];


            /*
             * Session lifecycle is controlled
             * ONLY through status.
             */
            if (
              officerSession.status !==
              'OPEN'
            ) {

              return callback?.({
                ok: false,

                error:
                  'This session is no longer available.'
              });
            }


            const room =
              `session:${requestedSessionId}`;


            await socket.join(
              room
            );


            return callback?.({
              ok: true,

              room
            });
          }


          return callback?.({
            ok: false,

            error:
              'Unsupported participant.'
          });

        } catch (error) {

          console.error(
            'Socket join-session error:',
            error
          );


          return callback?.({
            ok: false,

            error:
              'Unable to join session.'
          });
        }
      }
    );


    /* ========================================================
       SOCKET DISCONNECT
       ======================================================== */

    socket.on(
      'disconnect',
      (reason) => {

        console.log(
          `Socket disconnected: ${socket.id} (${reason})`
        );

        /*
         * IMPORTANT:
         *
         * Socket disconnect does NOT close
         * the communication session.
         *
         * The session remains OPEN and the
         * participant may reconnect later.
         */
      }
    );
  }
);


/* ============================================================
   GRACEFUL SHUTDOWN
   ============================================================ */

let shuttingDown =
  false;


async function shutdown(
  signal
) {

  if (shuttingDown) {
    return;
  }

  shuttingDown =
    true;


  console.log(
    `${signal} received. Shutting down PoliceConnect...`
  );


  /*
   * Stop accepting new HTTP requests.
   */
  server.close(
    async () => {

      try {

        await pool.end();

        console.log(
          'Database pool closed.'
        );

        process.exit(0);

      } catch (error) {

        console.error(
          'Shutdown error:',
          error
        );

        process.exit(1);
      }
    }
  );


  /*
   * Give existing connections a short
   * graceful-shutdown window.
   */
  setTimeout(
    () => {

      console.error(
        'Forced shutdown after timeout.'
      );

      process.exit(1);

    },
    10_000
  ).unref();
}


process.on(
  'SIGINT',
  () =>
    shutdown(
      'SIGINT'
    )
);


process.on(
  'SIGTERM',
  () =>
    shutdown(
      'SIGTERM'
    )
);
