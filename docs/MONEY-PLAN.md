# ABD Life – Money tracker plan

Repo: MrAdithya26/abd-life-android (app: www/index.html)
Backend: Supabase hefnywbrdmcsducowmck, function abd-bot, table life_store

> Account list, balances and loan details are NOT kept in this repo on purpose.
> They live only in Supabase (`life_store`, collections `accounts`, `loans`, `cards`, `fin`, `finset`).

## How to work
GOAL: full money tracker in ABD Life, in 3 phases. Do ONE phase at a time. Before each phase show a short plan
and token estimate, then wait for the owner's OK. After each phase: test, list what changed, STOP.
The owner says "start phase 2" or "start phase 3".

## Phase 1 – Accounts and entries
- "accounts" collection: name, kind (bank/card/cash/loan), owner, last4, opening balance + date, limit, limitGroup, active. Add/edit in app.
- Expense: account, amount, date, store (Local/Flipkart/Amazon/Other), category, optional note.
- Income: account, amount, source (Salary/Service/Shop/Other), optional note.
- Transfer between own accounts. Card bill payment = transfer, not an expense.
- Bank/cash balance = opening + in - out. Cards: outstanding and available limit.
- Edit and delete entries. Money tab lists all accounts.
- Create the owner's accounts (list kept in Supabase only), then build the APK.

## Phase 2 – Dashboard
- Week (Mon-Sun) and Month views, with previous/next buttons.
- Income, expense, net, and change from the previous period.
- Spending by category, store and account; income by source.
- Totals: bank + cash, card outstanding, loans left. Family group shown separately.
- Upcoming card bills and EMIs, with days left.
- Search and filter entries; export CSV.
- Simple charts without paid or online libraries.

## Phase 3 – Telegram
- Quick entry, e.g. "spent 500 fuel sbi", "got 2000 service cash", "paid 5000 hdfc card from sbi".
- Show buttons to choose the account if it is unclear; confirm each save with Undo.
- Commands: /balance, /week, /month.
- Alerts 3 days and 1 day before card bills and EMIs; weekly summary on Sunday evening.
- Never show more than the last 4 digits.

## Rules
- Back up life_store before each phase. Old entries and loans must keep working; entries without an account must not change new balances.
- No balances, account numbers or secrets in the repo.
- Free tools only. Keep the same signing key.
- Test the balance maths. Ask the owner before every deploy or push to main (a push builds the APK and sends it to Telegram).
- Never count a debt twice: loans that sit on a credit card are shown as the card's "loan part"; only the "purchases part" is added to card debt.

## What exists today (read 1 Jan 2027)
- App v1.2 (`www/index.html`): Money tab reads `finance` from `?app=load` (computed by SQL `public.abd_finance(p)`); spend/income via Add tab → `fin` docs.
- Bot v2.3.0 (live source, not in repo): `index.ts`, `app.ts`, `finance.ts` (loans, cards, EMIs, people, shop), `life.ts`, `vault.ts`, `lib.ts`.
- SQL: `abd_finance(jsonb)` works out totals, debt, checklist, loans, cards, people, payoff, timeline; `abd_fin_add(jsonb)` writes `fin` docs.
- `fin` entry types in use: expense, income, emi (loan), card (card payment), lend/borrow/repay/recv, shop_sale/shop_exp, save.
- Gaps found: no `accounts`; card bill payments are counted as money out (should be a transfer); card debt and on-card loans add up twice in `debt.total`; bot source is not in GitHub.

## Progress log
| Date | Step | Status | Notes |
|---|---|---|---|
| 2027-01-01 | Read code, live bot, money data; saved this plan | Done | Work branch `money-tracker` (no build on this branch) |
| 2027-01-01 | Phase 1 | Live: bot v2.4.0 deployed (function version 11); backup life_store_bak_20270101; SQL abd_accounts (bot/sql/phase1_accounts.sql, maths test passed); 16 accounts and card-loan links created in the database; bot v2.4.0 code in bot/src (accounts in load/add/patch, entry checks); app 1.3 Money tab (accounts, expense/income/transfer, edit/delete). Merged to main 1 Jan 2027, APK 1.3 built by GitHub Actions. Next: Phase 2 on your OK |
| 2027-01-01 | Phase 2 | Live (merged to main 1 Jan 2027, APK 1.4): backup life_store_bak_20270101_p2; app 1.4 dashboard (week Mon-Sun / month, prev/next, income/spending/EMIs/net with change, bars by category/store/account/source, family separate, standing totals, upcoming bills with days left), entry search/filters, CSV via Filesystem+Share plugins; 12 maths/filter/CSV tests passed. No bot change. Limit: app holds 62 days; older history comes with the Phase 3 bot deploy. Next: Phase 3 on your OK |
| 2027-01-01 | Phase 3 | Live (bot v2.5.0 = function version 12; merged to main 1 Jan 2027, APK 1.5): backup life_store_bak_20270101_p3; bot v2.5.0 (quick.ts: plain-text money entry with account buttons + Undo, /balance /week /month, Sunday 8:30 pm summary; alerts 3 days, 1 day, due day, overdue; app op fin_range); app 1.5 loads older months, CSV falls back to Documents. Parser: 21 sample messages pass. All 3 phases done. Open items: L10 closure (ask first, ~12 Jan), L07 principal check, card due days for HDFC 5877 and ICICI 1004/1005 |
