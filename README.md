# My English Hub / 我的英语学习空间

A standalone, responsive English-learning website with English/Chinese notebook entries, vocabulary, practice, exams, learning-status tracking, spaced review and progress reports. Built with HTML, CSS and JavaScript: no npm, build tool, or framework required.

## What works

- Bilingual dashboard and notebook with search, categories, create/edit/delete
- Vocabulary with British IPA, example sentences and Chinese definitions
- Question generation from saved learning items: multiple-choice, typed vocabulary, self-reviewed open questions
- Exam scoring and history with transparent disclosure of self-graded questions
- Per-item mastery status; two correct attempts **on different dates** are needed for `Mastered`. A later incorrect answer returns the item to `Needs Review`.
- Revision intervals based on answer streaks: 1 / 3 / 7 / 14 / 30 days
- Progress summaries and JSON backup/import
- Guest/local mode and cloud mode through Supabase Auth + database with RLS

## 1. Preview locally

Open `index.html` in a modern browser. With empty `config.js`, the website uses **local preview mode**. Your browser stores your notes; another device will not see them. Download JSON backups regularly.

You can also run `python3 -m http.server 8080` from this folder and open `http://localhost:8080`.

## 2. Create your Supabase database

1. In https://supabase.com/dashboard choose your organisation and create a Supabase project.
2. Open the project's **SQL Editor** and run `supabase/schema.sql`.
3. In **Project Settings → API Keys**, copy the *publishable key* (not service role / secret key).
4. Obtain the project URL in Supabase settings.
5. Edit `config.js`:

```js
window.ENGLISH_HUB_CONFIG = {
  supabaseUrl: 'https://YOUR_PROJECT_REF.supabase.co',
  supabasePublishableKey: 'sb_publishable_YOUR_KEY'
};
```

**Never** place a service role key, database password, or secret API key in `config.js`. This is client-side code, visible to all visitors. Security depends on the SQL RLS policies and Supabase Auth.

In **Authentication → URL Configuration**, add the public website's URL to the allowed redirect URLs if your account/email confirmation flow needs it. For email sign-up, users may need to confirm their email address before signing in; configure email delivery per Supabase guidance.

## 3. Deploy on GitHub Pages

Repository Settings → Pages → Deploy from a branch → main → / (root). The live site is https://dorispangaz-design.github.io/my-english-hub/ . Set the Supabase Authentication URL Configuration Site URL to this address and add it to allowed Redirect URLs. No Vercel account is required.

## Data storage and security

- In preview mode: browser `localStorage` only.
- In cloud mode: Supabase `learning_items`, `exam_sessions` (per-user row-level security). Auth sessions are stored in browser localStorage.
- JSON import restores notes, vocabulary, mastery and exam records as new copies; it never overwrites existing records. An explicit local-data migration is offered after cloud login.
- The website does **not** include external AI-powered grading or speech analysis. Open-ended answers are explicitly marked self-graded; score accuracy therefore depends on the learner's assessment.
- Take regular backups, keep private notes in your account, and consider Supabase paid backup features if you need strong recovery guarantees. No platform offers unconditional permanent retention.

## Files

- `index.html` — app layout
- `styles.css` — responsive styles
- `app.js` — logic, storage and tests
- `config.js` — **public** environment configuration
- `supabase/schema.sql` — database schema and row-level security
- `vercel.json` — static hosting settings

## Known limits before production

- Question generation uses saved knowledge and user-authored answer keys. UK word audio uses the browser speech synthesizer if available; AI-assisted open-answer grading and speech assessment are not configured.
- Human-graded answers are stored and shown as such, not silently auto-scored.
- Data is fetched in pages and exam saves use a transactional RPC with per-item version checking.
- Password reset uses Supabase recovery links and requires the website to be in Auth redirect settings.
- For production, review the database's Supabase Security Advisor and test sign-up, email verification, login, RLS isolation, backups and mobile compatibility.
