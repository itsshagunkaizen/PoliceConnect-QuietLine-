-- ============================================================
-- PoliceConnect
-- Initial database schema
--
-- IMPORTANT:
-- This schema does NOT contain real police personnel.
-- Production personnel must originate from an authorized
-- government / police verification integration.
-- ============================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;


-- ============================================================
-- 1. JURISDICTION HIERARCHY
-- ============================================================

CREATE TABLE IF NOT EXISTS states (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL,
    code text NOT NULL UNIQUE,
    active boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS districts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    state_id uuid NOT NULL REFERENCES states(id),
    name text NOT NULL,
    code text,
    active boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),

    UNIQUE (state_id, name)
);

CREATE TABLE IF NOT EXISTS police_units (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    district_id uuid NOT NULL REFERENCES districts(id),
    name text NOT NULL,
    unit_type text NOT NULL DEFAULT 'POLICE_STATION',
    code text,
    active boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),

    UNIQUE (district_id, name)
);

CREATE TABLE IF NOT EXISTS jurisdictions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    police_unit_id uuid NOT NULL REFERENCES police_units(id),
    name text NOT NULL,
    description text,
    active boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),

    UNIQUE (police_unit_id, name)
);


CREATE INDEX IF NOT EXISTS districts_state_idx
    ON districts(state_id);

CREATE INDEX IF NOT EXISTS police_units_district_idx
    ON police_units(district_id);

CREATE INDEX IF NOT EXISTS jurisdictions_unit_idx
    ON jurisdictions(police_unit_id);


-- ============================================================
-- 2. APPLICATION USERS
--
-- Citizens do NOT need an account for initial contact.
-- These users are primarily authenticated staff/admin users.
-- ============================================================

CREATE TABLE IF NOT EXISTS users (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

    username text UNIQUE,
    display_name text NOT NULL,

    role text NOT NULL CHECK (
        role IN (
            'OFFICER',
            'POLICE_ADMIN',
            'SYSTEM_ADMIN',
            'AUDITOR'
        )
    ),

    password_hash text,

    mfa_enabled boolean NOT NULL DEFAULT false,

    active boolean NOT NULL DEFAULT true,

    last_login_at timestamptz,

    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);


CREATE INDEX IF NOT EXISTS users_role_idx
    ON users(role);

CREATE INDEX IF NOT EXISTS users_active_idx
    ON users(active);


-- ============================================================
-- 3. AUTHENTICATED STAFF / OFFICER PROFILE
-- ============================================================

CREATE TABLE IF NOT EXISTS officer_profiles (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

    user_id uuid NOT NULL UNIQUE REFERENCES users(id),

    employee_reference text,
    designation text NOT NULL,

    verification_status text NOT NULL DEFAULT 'PENDING'
        CHECK (
            verification_status IN (
                'PENDING',
                'VERIFIED',
                'SUSPENDED',
                'REVOKED'
            )
        ),

    verification_source text,
    verification_reference text,
    verification_expires_at timestamptz,

    active boolean NOT NULL DEFAULT false,

    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);


CREATE INDEX IF NOT EXISTS officer_profiles_status_idx
    ON officer_profiles(verification_status);

CREATE INDEX IF NOT EXISTS officer_profiles_active_idx
    ON officer_profiles(active);


-- ============================================================
-- 4. OFFICER JURISDICTION ASSIGNMENTS
-- ============================================================

CREATE TABLE IF NOT EXISTS officer_jurisdictions (
    officer_id uuid NOT NULL REFERENCES officer_profiles(id)
        ON DELETE CASCADE,

    jurisdiction_id uuid NOT NULL REFERENCES jurisdictions(id)
        ON DELETE CASCADE,

    is_primary boolean NOT NULL DEFAULT false,

    assigned_at timestamptz NOT NULL DEFAULT now(),
    ended_at timestamptz,

    PRIMARY KEY (officer_id, jurisdiction_id)
);


CREATE INDEX IF NOT EXISTS officer_jurisdictions_jurisdiction_idx
    ON officer_jurisdictions(jurisdiction_id);


-- ============================================================
-- 5. OFFICER PRESENCE
--
-- Online state must eventually be controlled by authenticated
-- server-side presence / heartbeat, not by public clients.
-- ============================================================

CREATE TABLE IF NOT EXISTS officer_presence (
    officer_id uuid PRIMARY KEY REFERENCES officer_profiles(id)
        ON DELETE CASCADE,

    status text NOT NULL DEFAULT 'OFFLINE'
        CHECK (
            status IN (
                'ONLINE',
                'BUSY',
                'OFFLINE'
            )
        ),

    last_heartbeat_at timestamptz,

    updated_at timestamptz NOT NULL DEFAULT now()
);


-- ============================================================
-- 6. CITIZEN COMMUNICATION SESSIONS
--
-- Citizens can begin without an account.
--
-- The access token itself is NEVER stored here.
-- Only a cryptographic hash of the session credential is stored.
-- ============================================================

CREATE TABLE IF NOT EXISTS communication_sessions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

    officer_id uuid REFERENCES officer_profiles(id),

    jurisdiction_id uuid REFERENCES jurisdictions(id),

    access_token_hash text NOT NULL UNIQUE,

    status text NOT NULL DEFAULT 'OPEN'
        CHECK (
            status IN (
                'OPEN',
                'TRANSFERRED',
                'ESCALATED',
                'CLOSED',
                'EXPIRED'
            )
        ),

    urgency text NOT NULL DEFAULT 'NORMAL'
        CHECK (
            urgency IN (
                'NORMAL',
                'URGENT',
                'EMERGENCY'
            )
        ),

    emergency_notice_acknowledged boolean NOT NULL DEFAULT false,

    expires_at timestamptz,

    created_at timestamptz NOT NULL DEFAULT now(),
    closed_at timestamptz
);


CREATE INDEX IF NOT EXISTS communication_sessions_officer_idx
    ON communication_sessions(officer_id);

CREATE INDEX IF NOT EXISTS communication_sessions_jurisdiction_idx
    ON communication_sessions(jurisdiction_id);

CREATE INDEX IF NOT EXISTS communication_sessions_status_idx
    ON communication_sessions(status);

CREATE INDEX IF NOT EXISTS communication_sessions_created_idx
    ON communication_sessions(created_at);


-- ============================================================
-- 7. SESSION PARTICIPANTS
--
-- Allows future transfer/escalation/supervisor workflows.
-- ============================================================

CREATE TABLE IF NOT EXISTS session_participants (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

    session_id uuid NOT NULL REFERENCES communication_sessions(id)
        ON DELETE CASCADE,

    officer_id uuid REFERENCES officer_profiles(id),

    participant_type text NOT NULL CHECK (
        participant_type IN (
            'CITIZEN',
            'OFFICER',
            'SYSTEM'
        )
    ),

    joined_at timestamptz NOT NULL DEFAULT now(),
    left_at timestamptz
);


CREATE INDEX IF NOT EXISTS session_participants_session_idx
    ON session_participants(session_id);


-- ============================================================
-- 8. MESSAGES
-- ============================================================

CREATE TABLE IF NOT EXISTS messages (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

    session_id uuid NOT NULL REFERENCES communication_sessions(id)
        ON DELETE CASCADE,

    sender_type text NOT NULL CHECK (
        sender_type IN (
            'CITIZEN',
            'OFFICER',
            'SYSTEM'
        )
    ),

    sender_officer_id uuid REFERENCES officer_profiles(id),

    message_type text NOT NULL CHECK (
        message_type IN (
            'TEXT',
            'VOICE',
            'IMAGE',
            'VIDEO',
            'FILE',
            'VIDEO_REQUEST',
            'VOICE_REQUEST',
            'SYSTEM_EVENT'
        )
    ),

    body text,

    created_at timestamptz NOT NULL DEFAULT now()
);


CREATE INDEX IF NOT EXISTS messages_session_created_idx
    ON messages(session_id, created_at);


-- ============================================================
-- 9. ATTACHMENTS
--
-- Metadata is stored here.
-- Actual files belong in private object storage.
-- ============================================================

CREATE TABLE IF NOT EXISTS attachments (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

    message_id uuid NOT NULL REFERENCES messages(id)
        ON DELETE CASCADE,

    storage_key text NOT NULL UNIQUE,

    original_filename text,
    detected_mime_type text,
    declared_mime_type text,

    size_bytes bigint NOT NULL CHECK (size_bytes >= 0),

    sha256 text NOT NULL,

    scan_status text NOT NULL DEFAULT 'PENDING'
        CHECK (
            scan_status IN (
                'PENDING',
                'SCANNING',
                'CLEAN',
                'INFECTED',
                'REJECTED',
                'ERROR'
            )
        ),

    storage_status text NOT NULL DEFAULT 'PENDING'
        CHECK (
            storage_status IN (
                'PENDING',
                'STORED',
                'DELETED',
                'ERROR'
            )
        ),

    created_at timestamptz NOT NULL DEFAULT now(),
    scanned_at timestamptz
);


CREATE INDEX IF NOT EXISTS attachments_message_idx
    ON attachments(message_id);

CREATE INDEX IF NOT EXISTS attachments_scan_status_idx
    ON attachments(scan_status);


-- ============================================================
-- 10. CONSENT EVENTS
--
-- Consent is represented as an event.
-- It is NOT inferred from simply clicking "send".
-- ============================================================

CREATE TABLE IF NOT EXISTS consent_events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

    session_id uuid NOT NULL REFERENCES communication_sessions(id)
        ON DELETE CASCADE,

    consent_type text NOT NULL CHECK (
        consent_type IN (
            'EMERGENCY_NOTICE',
            'SHARE_PERSONAL_DETAILS',
            'SHARE_ATTACHMENT',
            'VOICE_CONNECTION',
            'VIDEO_CONNECTION'
        )
    ),

    granted boolean NOT NULL,

    policy_version text NOT NULL,

    created_at timestamptz NOT NULL DEFAULT now()
);


CREATE INDEX IF NOT EXISTS consent_events_session_idx
    ON consent_events(session_id, created_at);


-- ============================================================
-- 11. AUDIT LOG
--
-- Administrative/security events only.
-- Citizen message content should not be copied into audit logs.
-- ============================================================

CREATE TABLE IF NOT EXISTS audit_events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

    actor_user_id uuid REFERENCES users(id),

    action text NOT NULL,

    target_type text,
    target_id uuid,

    jurisdiction_id uuid REFERENCES jurisdictions(id),

    metadata jsonb,

    created_at timestamptz NOT NULL DEFAULT now()
);


CREATE INDEX IF NOT EXISTS audit_events_actor_idx
    ON audit_events(actor_user_id, created_at);

CREATE INDEX IF NOT EXISTS audit_events_target_idx
    ON audit_events(target_type, target_id);

CREATE INDEX IF NOT EXISTS audit_events_created_idx
    ON audit_events(created_at);


-- ============================================================
-- 12. NOTIFICATION / DELIVERY EVENTS
-- ============================================================

CREATE TABLE IF NOT EXISTS message_delivery_events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

    message_id uuid NOT NULL REFERENCES messages(id)
        ON DELETE CASCADE,

    event_type text NOT NULL CHECK (
        event_type IN (
            'QUEUED',
            'DELIVERED',
            'READ',
            'FAILED'
        )
    ),

    created_at timestamptz NOT NULL DEFAULT now()
);


CREATE INDEX IF NOT EXISTS message_delivery_message_idx
    ON message_delivery_events(message_id, created_at);


-- ============================================================
-- 13. SESSION TRANSFER / ESCALATION
-- ============================================================

CREATE TABLE IF NOT EXISTS session_transfers (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

    session_id uuid NOT NULL REFERENCES communication_sessions(id)
        ON DELETE CASCADE,

    from_officer_id uuid REFERENCES officer_profiles(id),

    to_officer_id uuid REFERENCES officer_profiles(id),

    reason text,

    created_at timestamptz NOT NULL DEFAULT now()
);


CREATE INDEX IF NOT EXISTS session_transfers_session_idx
    ON session_transfers(session_id, created_at);


-- ============================================================
-- 14. DATA RETENTION POLICY CONFIGURATION
--
-- Actual retention periods must be approved by the responsible
-- authority/legal/privacy team. No arbitrary deletion period is
-- hard-coded here.
-- ============================================================

CREATE TABLE IF NOT EXISTS retention_policies (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

    policy_name text NOT NULL UNIQUE,

    resource_type text NOT NULL,

    retention_days integer NOT NULL CHECK (retention_days > 0),

    policy_version text NOT NULL,

    active boolean NOT NULL DEFAULT false,

    approved_by text,
    approved_at timestamptz,

    created_at timestamptz NOT NULL DEFAULT now()
);


-- ============================================================
-- 15. GOVERNMENT INTEGRATION SOURCES
--
-- This stores the provenance of authoritative personnel data.
-- It does NOT create verification by itself.
-- ============================================================

CREATE TABLE IF NOT EXISTS verification_sources (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

    source_name text NOT NULL UNIQUE,

    adapter_name text NOT NULL,

    environment text NOT NULL DEFAULT 'DEMO'
        CHECK (
            environment IN (
                'DEMO',
                'STAGING',
                'PRODUCTION'
            )
        ),

    active boolean NOT NULL DEFAULT false,

    created_at timestamptz NOT NULL DEFAULT now()
);


-- ============================================================
-- 16. INTEGRATION SYNC RECORDS
-- ============================================================

CREATE TABLE IF NOT EXISTS verification_sync_events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

    source_id uuid NOT NULL REFERENCES verification_sources(id),

    external_reference text,

    event_type text NOT NULL,

    success boolean NOT NULL,

    details jsonb,

    created_at timestamptz NOT NULL DEFAULT now()
);


CREATE INDEX IF NOT EXISTS verification_sync_source_idx
    ON verification_sync_events(source_id, created_at);


-- ============================================================
-- END OF SCHEMA
-- ============================================================