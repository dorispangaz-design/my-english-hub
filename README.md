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

## 3. Deploy publicly on Vercel

1. Create a GitHub repository named `my-english-hub` and upload the files in this folder, retaining the folder structure.
2. Connect GitHub to your Vercel account at https://vercel.com.
3. Choose **Add New → Project → Import Git Repository** and select `my-english-hub`.
4. **Framework preset:** Other. **Build command:** leave blank. **Output directory:** project root / default static output. Deploy.
5. Vercel will return an actual HTTPS URL such as `https://my-english-hub-xyz.vercel.app`. Do not assume the exact subdomain until deployment confirms it.
6. Open the link on a phone and another computer, sign in on both, and verify the same notes appear.

For a no-build static app, an alternative is GitHub Pages or Netlify, although Vercel is the intended deployment target here.

## Data storage and security

- In preview mode: browser `localStorage` only.
- In cloud mode: Supabase `learning_items`, `exam_sessions` (per-user row-level security). Auth sessions are stored in browser localStorage.
- JSON import creates new copies of learning items and starts those copies with a fresh learning history. It intentionally does not overwrite other users' data or import old exam scores.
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

- No AI-assisted question generation, listening assessment, audio playback or speech evaluation yet.
- Human-graded answers are stored and shown as such, not silently auto-scored.
- The small app downloads all notes for the current user, so pagination should be added for very large libraries.
- A lost password is handled by Supabase's account recovery outside the current app; password reset UI is a future improvement.
- For production, review the database's Supabase Security Advisor and test sign-up, email verification, login, RLS isolation, backups and mobile compatibility.
