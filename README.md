# Order enforcement backend (Vercel + Next.js 14)

Production-ready backend for enforcing **“one iced tea per employee”** for an Ecwid/Lightspeed E‑Series store.

## What it does

- Customers provide an Employee ID (e.g., `sNumber` / `eNumber`) before checkout.
- Backend records the Employee ID and blocks repeat purchases of the iced tea product.
- Enforcement is **server-side** via an Ecwid “order created” webhook: duplicates (or missing Employee ID) are cancelled.

## Environment variables

Set these in Vercel Project Settings → Environment Variables:

- `SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY` (server-side only)
- `ECWID_STORE_ID`
- `ECWID_SECRET_TOKEN` (Bearer token, server-side only)
- `ICED_TEA_PRODUCT_ID` (number)
- `WEBHOOK_SHARED_SECRET` (string)

## Database migration

Run the SQL in `supabase/migrations/001_tea_claims.sql` against your Supabase Postgres database.

## API routes

### 1) POST `/api/tea/eligibility`

Validates and upserts `employeeId` into `public.tea_claims` and returns whether the ID is eligible.

Request body:
```json
{ "employeeId": "S123456", "email": "a@b.com", "name": "Jane Doe", "phone": "555-555-5555" }
```

Response:
- `{ "eligible": true }`
- `{ "eligible": false, "reason": "Already claimed iced tea." }`

Example:
```bash
curl -sS -X POST "http://localhost:3000/api/tea/eligibility" \
  -H "content-type: application/json" \
  -d '{"employeeId":"S123456","email":"jane@example.com","name":"Jane Doe"}'
```

### 2) POST `/api/ecwid/webhook/order-created`

Ecwid webhook endpoint that enforces “one iced tea per employee” by cancelling duplicate (or missing Employee ID) orders.

Authentication:
- Header `x-webhook-secret` **must** match `WEBHOOK_SHARED_SECRET`.

Example (shape varies; this is only a minimal example):
```bash
curl -sS -X POST "http://localhost:3000/api/ecwid/webhook/order-created" \
  -H "content-type: application/json" \
  -H "x-webhook-secret: $WEBHOOK_SHARED_SECRET" \
  -d '{
    "id": 123456789,
    "email": "jane@example.com",
    "items": [{ "productId": 111111, "quantity": 1 }],
    "orderExtraFields": [{ "title": "Employee ID", "value": "S123456" }]
  }'
```

Notes:
- If the order does **not** contain `ICED_TEA_PRODUCT_ID`, the webhook returns `200` quickly.
- If Employee ID is missing or already claimed, the webhook **cancels** the order and still returns `200` to avoid retries.

## Configure Ecwid webhook

1. Create an order-created webhook in Ecwid that points to:
   - `https://<your-vercel-domain>/api/ecwid/webhook/order-created`
2. Configure your webhook sender to include the header:
   - `x-webhook-secret: <WEBHOOK_SHARED_SECRET>`

## Frontend integration (recommended)

Before allowing checkout:

1. Collect Employee ID in the storefront UI.
2. Call `POST /api/tea/eligibility` from frontend JavaScript.
3. If `{ eligible: false }`, block checkout and show the reason.

Important:
- Frontend checks are only UX; the webhook route is the hard enforcement.
- Never expose `SUPABASE_SERVICE_ROLE_KEY` or `ECWID_SECRET_TOKEN` to the browser.

## Deploy to Vercel

1. Push this repo to GitHub.
2. Import into Vercel.
3. Set the environment variables listed above.
4. Deploy.

