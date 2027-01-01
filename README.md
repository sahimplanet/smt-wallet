# SMT Wallet

Responsive navy-and-brass landing page and six-step account-opening walkthrough.

## Run locally

Open `index.html` in a browser or serve the repository directory using any static file server. There is no build step or frontend dependency.

## Prototype behavior

- The account-opening dialog walks through sample personal details, ID image previews, mock phone/email codes, a local selfie preview, and a review screen.
- Demo verification code is `123456`. No SMS, email, CAPTCHA, identity check, or account application is actually performed.
- ID photos and selfie previews are kept only in the open browser tab, are never uploaded, and are cleared when the dialog is closed or restarted.
- The form does not call Supabase or any other backend, use local/session storage, or submit or persist entered values. Use fictional information and sample images only.
- Login is not implemented in this design prototype.
- Legal policy links and account-opening confirmation are placeholders, not published policies or a real application receipt.

The Supabase migration and Edge Function files in `supabase/` are separate backend scaffolding from earlier work. This landing page does not load or call them. Do not deploy the banking or identity flows as a real service until they have been reviewed, configured, and connected deliberately with appropriate privacy, security, and regulatory safeguards.

This prototype is not a bank or a production-ready financial service. Its UI walkthrough does not open an account or establish eligibility.
