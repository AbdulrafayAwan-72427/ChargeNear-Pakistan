# ⚡ ChargeNear Pakistan

A peer-to-peer EV charger discovery, hosting, and booking platform for
Pakistan — starting with Islamabad–Rawalpindi. EV drivers find
community-hosted chargers on an English-labelled map, request a booking in
Pakistan Time (PKT), and get the exact location only after the host
accepts. Hosts list their chargers, publish availability windows, and
approve or decline booking requests without exposing their exact address
or private access details publicly.

> **Status:** live at **https://chargenear-pakistan.vercel.app** (Vercel
> Hobby). The booking lifecycle (request → accept → check-in → complete)
> is built and the Phase 3 schema is applied to the production database;
> payments are intentionally deferred. Demo chargers shown on the map are
> clearly labelled demonstration data, not real listings.

## Features

- **Map & list discovery** — Leaflet map (CARTO basemaps, Stadia when keyed) with
  search and filters for connector type, AC/DC, power, and access type.
  Demo chargers degrade to "unknown" status after 24 hours without a
  fresh report.
- **Accounts & roles** — email/password auth (Supabase), protected
  routes, and a reviewer role that approves or rejects charger listings.
- **Host management** — create/edit/submit/withdraw charger listings,
  publish availability windows (overlap-proof at the database level),
  and accept/decline booking requests. Accepting one request
  automatically declines competing requests for the same slot. Hosts can
  also cancel a confirmed booking before it starts (with a reason),
  complete a checked-in session, or end one early with a reason.
- **Driver bookings** — request a session (35-minute lead time,
  30 min–8 h duration, PKT with overnight display), then manage it from
  **My Bookings**: cancel (late-cancellation warning inside 2 hours),
  check in, complete, or end early with a reason.
- **Privacy by design** — public listings show only approximate
  locations. The exact address and coordinates are revealed to the
  driver only after host acceptance, and only until 2 hours after the
  session ends. Private access instructions (gate codes/PINs) are never
  returned by the API. Hosts never see driver contact details.
- **Server-authoritative state** — every mutation goes through
  PostgreSQL `SECURITY DEFINER` RPCs with row-level security,
  optimistic-concurrency version checks, exclusion constraints against
  overlapping sessions, and idempotent booking submission with
  lost-response recovery.

## Tech stack

| Layer | Choice |
| --- | --- |
| Frontend | React 19, TypeScript, Vite, Tailwind CSS 4, React Router |
| Maps | Leaflet + react-leaflet, Stadia Maps tiles |
| Backend | Supabase (PostgreSQL, Auth, RLS, PL/pgSQL RPCs) |
| Tests | Node built-in test runner + Chrome DevTools Protocol browser checks |
| Lint | oxlint |

All user-facing times are **Asia/Karachi (PKT)**, independent of the
visitor's browser timezone.

## Getting started

```bash
npm install
cp .env.example .env.local   # then fill in your Supabase values
npm run dev                  # http://localhost:5173
```

Environment variables (names only — see `.env.example`):

- `VITE_SUPABASE_URL` — Supabase project URL
- `VITE_SUPABASE_ANON_KEY` — Supabase **anon** (public) key. Never put
  the service-role key in browser code.
- `VITE_STADIA_API_KEY` — optional; localhost works without a key
- `VITE_MAP_TILE_URL` — optional custom tile server override

Without Supabase values the app still runs and shows the labelled demo
chargers; community listings and bookings need a configured backend.

### Database

Schema lives in `supabase/migrations/` (apply in order), with matching
rollbacks in `supabase/rollbacks/`:

1. `20261117_phase2b_chargers.sql` — chargers, roles, public view,
   reviewer queue RPCs
2. `20261118_phase3_bookings.sql` — availability windows, bookings,
   booking lifecycle + location-disclosure RPCs

### Scripts

```bash
npm run dev          # dev server (primary backend, .env.local)
npm run dev:test     # dev server (disposable test backend, .env.test.local)
npm run typecheck    # tsc --noEmit
npm run lint         # oxlint
npm run build        # production build
npm test             # Node tests (integration tests need the test backend)
```

Integration tests mutate a **disposable** Supabase project only, and
refuse to run unless `ALLOW_DISPOSABLE_TEST_MUTATIONS=true` is set in
`.env.test.local` — they also hard-assert the target project so they can
never touch the primary database.

## Project structure

```text
src/
  pages/        Map, SignIn/SignUp, Dashboard, MyBookings, MyChargers, ReviewQueue
  components/   booking (request modal, booking card), charger, host modals, Navbar
  contexts/     AuthContext (Supabase session)
  data/         demo chargers (labelled demonstration data)
  types/        Charger, Booking, and database row types
  utils/        PKT date/time, booking rules, filters, safe redirects
supabase/
  migrations/   SQL schema + RPCs
  rollbacks/    matching rollback scripts
tests/          unit + integration + browser (CDP) tests
```

## Roadmap

- [x] Auth, map discovery, demo chargers
- [x] Community chargers, host management, reviewer queue
- [x] Host availability, driver booking requests, host accept/decline
- [x] Driver My Bookings (cancel / check-in / complete / exact location)
- [x] Host session controls (cancel / complete / end early)
- [x] Production deployment (Vercel)
- [ ] Payments (Pakistan gateway), notifications, ratings

## Author

Built by **Abdul Rafay Awan** — BS Artificial Intelligence student at
Riphah International University, Islamabad.
