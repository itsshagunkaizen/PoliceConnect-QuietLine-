require('dotenv').config();

const bcrypt = require('bcrypt');
const { Pool } = require('pg');

if (!process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL is required.');
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL
});

async function main() {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    /*
     * ========================================================
     * DEMO DATA ONLY
     *
     * These records are synthetic.
     * They are NOT real police personnel.
     * They must never be presented as government-verified
     * personnel in a production deployment.
     * ========================================================
     */

    const stateResult = await client.query(
      `
      INSERT INTO states (name, code)
      VALUES ('Punjab', 'PB')
      ON CONFLICT (code)
      DO UPDATE SET
        name = EXCLUDED.name,
        active = true
      RETURNING id
      `
    );

    const stateId = stateResult.rows[0].id;

    const districtResult = await client.query(
      `
      INSERT INTO districts (
        state_id,
        name,
        code
      )
      VALUES (
        $1,
        'Ludhiana',
        'LDH'
      )
      ON CONFLICT (state_id, name)
      DO UPDATE SET
        code = EXCLUDED.code,
        active = true
      RETURNING id
      `,
      [stateId]
    );

    const districtId = districtResult.rows[0].id;

    const unitResult = await client.query(
      `
      INSERT INTO police_units (
        district_id,
        name,
        unit_type,
        code
      )
      VALUES (
        $1,
        'Demo Citizen Assistance Unit',
        'DEMO_UNIT',
        'DEMO-LDH-01'
      )
      ON CONFLICT (district_id, name)
      DO UPDATE SET
        active = true
      RETURNING id
      `,
      [districtId]
    );

    const policeUnitId = unitResult.rows[0].id;

    const jurisdictionResult = await client.query(
      `
      INSERT INTO jurisdictions (
        police_unit_id,
        name,
        description
      )
      VALUES (
        $1,
        'Demo Jurisdiction A',
        'Synthetic jurisdiction used only for development and testing.'
      )
      ON CONFLICT (police_unit_id, name)
      DO UPDATE SET
        description = EXCLUDED.description,
        active = true
      RETURNING id
      `,
      [policeUnitId]
    );

    const jurisdictionId = jurisdictionResult.rows[0].id;

    const passwordHash = await bcrypt.hash(
      'DemoOnly-ChangeBeforeProduction-123!',
      12
    );

    const userResult = await client.query(
      `
      INSERT INTO users (
        username,
        display_name,
        role,
        password_hash,
        active
      )
      VALUES (
        'demo.officer',
        'Demo Officer',
        'OFFICER',
        $1,
        true
      )
      ON CONFLICT (username)
      DO UPDATE SET
        display_name = EXCLUDED.display_name,
        role = EXCLUDED.role,
        password_hash = EXCLUDED.password_hash,
        active = true
      RETURNING id
      `,
      [passwordHash]
    );

    const userId = userResult.rows[0].id;

    const officerResult = await client.query(
      `
      INSERT INTO officer_profiles (
        user_id,
        employee_reference,
        designation,
        verification_status,
        verification_source,
        verification_reference,
        active
      )
      VALUES (
        $1,
        'DEMO-EMP-001',
        'Demo Response Officer',
        'VERIFIED',
        'SYNTHETIC_DEMO',
        'DEMO-VERIFICATION-001',
        true
      )
      ON CONFLICT (user_id)
      DO UPDATE SET
        designation = EXCLUDED.designation,
        verification_status = EXCLUDED.verification_status,
        verification_source = EXCLUDED.verification_source,
        verification_reference = EXCLUDED.verification_reference,
        active = true
      RETURNING id
      `,
      [userId]
    );

    const officerId = officerResult.rows[0].id;

    await client.query(
      `
      INSERT INTO officer_jurisdictions (
        officer_id,
        jurisdiction_id,
        is_primary
      )
      VALUES (
        $1,
        $2,
        true
      )
      ON CONFLICT (
        officer_id,
        jurisdiction_id
      )
      DO UPDATE SET
        is_primary = true,
        ended_at = NULL
      `,
      [officerId, jurisdictionId]
    );

    await client.query(
      `
      INSERT INTO officer_presence (
        officer_id,
        status,
        last_heartbeat_at
      )
      VALUES (
        $1,
        'ONLINE',
        now()
      )
      ON CONFLICT (officer_id)
      DO UPDATE SET
        status = 'ONLINE',
        last_heartbeat_at = now(),
        updated_at = now()
      `,
      [officerId]
    );

    await client.query(
      `
      INSERT INTO verification_sources (
        source_name,
        adapter_name,
        environment,
        active
      )
      VALUES (
        'Synthetic Demo Source',
        'synthetic',
        'DEMO',
        true
      )
      ON CONFLICT (source_name)
      DO UPDATE SET
        adapter_name = EXCLUDED.adapter_name,
        environment = 'DEMO',
        active = true
      `
    );

    await client.query('COMMIT');

    console.log('');
    console.log('==============================================');
    console.log(' PoliceConnect synthetic demo data created');
    console.log('==============================================');
    console.log('');
    console.log('State:        Punjab');
    console.log('District:     Ludhiana');
    console.log('Police Unit:  Demo Citizen Assistance Unit');
    console.log('Jurisdiction: Demo Jurisdiction A');
    console.log('Officer:      Demo Officer');
    console.log('');
    console.log('IMPORTANT:');
    console.log('All personnel and verification data above are');
    console.log('synthetic DEMO records and are NOT real police');
    console.log('personnel.');
    console.log('');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((error) => {
  console.error('');
  console.error('Demo seed failed:');
  console.error(error);
  process.exit(1);
});