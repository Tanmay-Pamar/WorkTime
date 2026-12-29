# WorkTime — static version (HTML + CSS + JavaScript + Supabase)

This is WorkTime as plain files: no build step, no server code and no Node.js needed. Upload the folder to any web host (cPanel, Hostinger, GitHub Pages, Cloudflare Pages, Netlify, an S3 bucket and so on) and it runs in the browser. Accounts and data are stored in **Supabase**, a hosted Postgres database with built-in logins.

```
index.html            ← the page your domain serves
css/style.css         ← all styling
js/config.js          ← put your Supabase URL + anon key here
js/app.js             ← the whole app (pages, clock, timesheets, reports, profile)
supabase/schema.sql   ← run once in Supabase to create the tables and security rules
```

## Setup (about 10 minutes)

### 1. Create the database
1. Sign up at <https://supabase.com> and click **New project**.
2. When it's ready, open **SQL Editor → New query**, paste everything from `supabase/schema.sql`, and click **Run**.
   This creates the `jobs` and `shifts` tables, turns on Row Level Security so each person can only see their own data, and adds a helper that lets people delete their own account.

### 2. Connect the site to it
1. In Supabase, open **Project Settings → API** (or click **Connect**).
2. Copy the **Project URL** and the **anon / publishable** key.
3. Open `js/config.js` and replace `YOUR_SUPABASE_URL` and `YOUR_SUPABASE_ANON_KEY` with them.

The anon key is meant to be public. Never put the `service_role` or secret key in these files.

### 3. Tell Supabase about your domain
In **Authentication → URL Configuration**:
- **Site URL**: your site's address, for example `https://worktime.yourdomain.com`
- **Redirect URLs**: add `https://worktime.yourdomain.com/**`

Without this step, the links in confirmation and password-reset emails send people to the wrong place.

### 4. Upload
Upload the files to your host, keeping the folder structure, so that `index.html` is the page your domain opens. That's it.

## Email confirmation
By default Supabase asks new users to confirm their email before they can log in. You can turn this off in **Authentication → Sign In / Providers → Email → Confirm email** if you'd rather people start straight away.

Supabase's built-in email sender is rate-limited and meant for testing. For real use, add your own SMTP provider under **Authentication → Emails → SMTP Settings**.

## Features
- Email and password accounts with sign up, log in, log out and **forgot password**.
- Multiple jobs, each with its own hourly rate and colour.
- Clock in / out with a live timer; only one active shift at a time (enforced by the database).
- Unpaid break minutes, notes, and manual add, edit or delete of past shifts.
- Timesheets filtered by date range and job, plus CSV export.
- Dashboard with this month's and this week's totals and an earnings-by-job chart.
- All-time report per job.
- Profile: change username, email or password, sign out other devices, delete the account.

## Differences from the original Netlify version
- People log in with an **email address** instead of only a username, because Supabase Auth works with emails. The username is still shown in the app and can be changed in Profile.
- Forgotten passwords can be reset by email.
- Accounts and data aren't copied over automatically. To keep your old records, use **Export CSV** on the old site first.
- Page addresses use `#/…` (for example `yourdomain.com/#/timesheets`), so no server rewrite rules are needed on any host.

## Notes
- Times use the local clock of the device you're using.
- Earnings are gross estimates before tax, CPP, EI, vacation pay and other deductions.
- Reports use each job's current hourly rate, including for older shifts.
- Supabase-js and Chart.js load from the jsDelivr CDN, so visitors need an internet connection (which the database needs anyway).
