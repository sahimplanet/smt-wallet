# SMT Wallet — Supabase-backed banking prototype

Responsive landing page and account-flow prototype for the `smt-wallet` repository. The frontend is static HTML/CSS/JavaScript; Supabase Auth and Edge Functions handle authentication and requests that touch account data.

## Run locally

Open `index.html` in a browser or serve this directory using a static server. The project URL and **publishable** key are in `config.js`. A publishable key is intended for browser use; never put a `service_role` or secret key in frontend code.

## Supabase setup

1. Review `supabase/migrations/20270101000000_morrow_account_flows.sql`, then apply it to the intended Supabase project (`supabase link` followed by `supabase db push` with the Supabase CLI).
2. Deploy the Edge Functions with the Supabase CLI: `username-login`, `request-password-reset-otp`, `complete-password-reset`, `recover-username`, `create-support-request`, and `submit-loan-request`. Their shared helpers are in `supabase/functions/_shared`.
3. Configure and test a real SMS provider in Supabase Auth, enable phone OTP, and set appropriate Auth rate limits and allowed redirect/site URLs. Password reset uses SMS OTP; the reset endpoint requires a password of at least 12 characters.
4. Provision each customer through a trusted onboarding process: create their Supabase Auth user and matching `profiles` row. Store phone numbers in E.164 format (for example, `+15551234567`). The profile's `email` is used internally to map username sign-in to Supabase's email/password Auth; the customer logs in with their username, not email.
5. Add support-agent operational procedures to review `username_recovery_requests`, contact the customer through an independently verified channel, and mark review results. The endpoint returns the same generic response for matching and non-matching identity details. Do not send usernames or account data by unverified SMS/email.
6. Configure appropriate database backups, log retention, abuse monitoring, Auth/Edge Function rate limits, privacy notices, consent, data-retention/deletion procedures, and a reviewed production domain before real users.

Edge Functions use Supabase's server-side `SUPABASE_URL`, `SUPABASE_ANON_KEY` (or `SUPABASE_PUBLISHABLE_KEY`) and `SUPABASE_SERVICE_ROLE_KEY` environment values. The service-role key is only used server-side and must never be copied into `config.js` or otherwise exposed to a browser.

## What is connected and what is not

- Username/password sign-in uses a server-side lookup and Supabase Auth. Successful sign-in requires a provisioned Auth user and matching profile.
- Password recovery requests a Supabase SMS OTP and verifies it before changing the password.
- Username recovery checks the provided account number, ID, registered phone, name, and date of birth server-side and queues a generic review request. A support-agent process is still required to review it; the function does not reveal the username.
- Support-call and account-closure requests create authenticated tickets. Account closure is a support request, not an immediate account deletion.
- Loan requests are submitted to a review queue only after the backend checks six months of membership. This is not a credit offer or automatic approval.
- Dashboard balance, debt, and transactions remain clearly labeled **sample data**. This prototype does not connect to a core banking, payments, or ledger system and must not present sample values as a customer's real balance.

## Security and production readiness

This is not a bank or a production-ready financial service. Never collect real government ID, account numbers, credentials, or other sensitive customer data using an unreviewed deployment. The migration stores identity verification fields in the private-to-client `profiles` table for the requested recovery check; before production, obtain a privacy/security review, minimize and protect sensitive data (including encryption/key management, retention/deletion, access monitoring, and incident response), and consider an established identity-verification provider. Supabase service-role access bypasses RLS and is restricted here to Edge Functions. Do not deploy until the project schema, SMS setup, policies, operational queues, and legal/regulatory requirements have been independently reviewed.
