# QuietLine

QuietLine is an India-focused anonymous intake client for connecting a person with an authorized, verified local police responder. It deliberately contains no seeded officer, area, telephone, or message data.

## What is required before launch

1. Obtain an authorized police/dispatch data source and written approval to publish responder records.
2. Provision PostgreSQL and run `schema.sql`.
3. Configure `.env` from `.env.example`.
4. Import only records that have been verified by the authorized source through `POST /api/admin/officers`.
5. Configure a private S3-compatible bucket for attachments. The API rejects uploads when object storage is not configured.
6. Serve over HTTPS and put the app behind a managed WAF/reverse proxy.

## Run

```powershell
npm install
Copy-Item .env.example .env
# edit .env with real infrastructure values
psql $env:DATABASE_URL -f schema.sql
npm start
```

Open `http://localhost:8080`. The app shows no officers until verified database records exist.

## Data rules

- `GET /api/areas` returns only active service areas.
- `GET /api/officers?areaId=...` returns only active officers with a non-null `verified_at`.
- Anonymous sessions do not require a victim name, phone, email, or account.
- Officer phone numbers are read from the verified database record, never from browser code.
- Admin sync requires `x-admin-token` and should be called only by an authorized police integration.
- Do not expose this server publicly until the officer identity verification and retention policy have been approved.

This repository provides the application and API contract. It cannot create or certify real police data; that data must come from an authorized Indian police/dispatch system.
