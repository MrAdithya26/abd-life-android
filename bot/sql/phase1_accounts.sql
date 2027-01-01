-- ABD Life money tracker – Phase 1 (1 Jan 2027): account balances.
-- No balances or account numbers here: account documents live only in life_store (coll = 'accounts').
--
-- accounts/<id> fields: name, kind (bank|card|cash|loan), owner, grp (personal|family|business),
--   last4, opening (number|null = not set), openingDate (YYYY-MM-DD), limit, limitGroup, loans [ids], active, note
-- loans/<id> may carry: card (account id the loan sits on), account (loan account id)
-- fin/<id> new fields: account, toAccount (transfer), store, source
--
-- Bank/cash balance = opening + money in - money out, counting only entries on/after openingDate with that account.
-- Card outstanding  = opening + purchases/withdrawals - payments/refunds (same date rule). EMIs of loans on a card
--   do not change the card's used amount here; they are counted once as EMIs. Bill payment = transfer (not spending).
-- Loan part of a card = principal left of the loans that sit on it; purchases part = used - loan part.
-- Debt total = loans + card purchases part + people (so an on-card loan is never counted twice).
create or replace function public.abd_accounts(p jsonb default '{}'::jsonb)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare fx jsonb; outj jsonb;
begin
  fx := public.abd_finance(p);
  with a as (
    select split_part(path, '/', 2) id, data d,
      coalesce(nullif(data->>'kind', ''), 'bank') kind,
      nullif(data->>'opening', '')::float8 opening,
      coalesce(nullif(data->>'openingDate', '')::date, date '1900-01-01') od,
      nullif(data->>'limit', '')::float8 lim,
      nullif(data->>'limitGroup', '') lg
    from life_store where coll = 'accounts'
  ),
  f as (
    select data->>'type' t, coalesce(nullif(data->>'amount', '')::float8, 0) amt, (data->>'date')::date dt,
      nullif(data->>'account', '') acc, nullif(data->>'toAccount', '') toacc
    from life_store where coll = 'fin' and coalesce(data->>'date', '') ~ '^\d{4}-\d{2}-\d{2}$'
  ),
  lo as (select x->>'id' id, coalesce((x->>'principalLeft')::float8, 0) pl, x->>'status' st from jsonb_array_elements(fx->'loans') x),
  ln as (select split_part(path, '/', 2) id, nullif(data->>'card', '') card, nullif(data->>'account', '') account from life_store where coll = 'loans'),
  mv as (
    select a.id,
      (select coalesce(sum(amt), 0) from f where f.dt >= a.od and (
         (f.acc = a.id and f.t in ('income', 'recv', 'borrow', 'shop_sale')) or (f.t = 'transfer' and f.toacc = a.id))) m_in,
      (select coalesce(sum(amt), 0) from f where f.dt >= a.od and (
         (f.acc = a.id and f.t in ('expense', 'emi', 'card', 'lend', 'repay', 'shop_exp', 'save')) or (f.t = 'transfer' and f.acc = a.id))) m_out,
      (select coalesce(sum(amt), 0) from f where f.dt >= a.od and (
         (f.acc = a.id and f.t in ('expense', 'shop_exp')) or (f.t = 'transfer' and f.acc = a.id))) c_charge,
      (select coalesce(sum(amt), 0) from f where f.dt >= a.od and (
         (f.acc = a.id and f.t in ('income', 'recv')) or (f.t = 'transfer' and f.toacc = a.id))) c_credit,
      (select coalesce(sum(lo.pl), 0) from ln join lo on lo.id = ln.id and lo.st = 'active' where ln.card = a.id) loan_part,
      (select coalesce(sum(lo.pl), 0) from ln join lo on lo.id = ln.id and lo.st = 'active'
         where ln.account = a.id or ln.id in (select jsonb_array_elements_text(coalesce(a.d->'loans', '[]')))) loan_left
    from a
  ),
  b as (
    select a.*, mv.*,
      case when a.kind = 'card' then case when a.opening is null then null else a.opening + mv.c_charge - mv.c_credit end
           when a.kind = 'loan' then mv.loan_left
           else case when a.opening is null then null else a.opening + mv.m_in - mv.m_out end end bal
    from a join mv using (id)
  ),
  g as (
    select coalesce(lg, id) gid, max(lim) glim, sum(bal) gused, sum(loan_part) gloan, bool_and(bal is not null) known
    from b where kind = 'card' group by coalesce(lg, id)
  )
  select jsonb_build_object(
    'asOf', (now() at time zone 'Asia/Kolkata')::date,
    'accounts', (select coalesce(jsonb_agg(b.d || jsonb_build_object('id', b.id, 'kind', b.kind, 'balance', round(b.bal::numeric, 2),
        'in', b.m_in, 'out', b.m_out, 'loanPart', round(b.loan_part::numeric),
        'purchasesPart', case when b.kind = 'card' and b.bal is not null and b.lg is null then round(greatest(b.bal - b.loan_part, 0)::numeric) end,
        'available', case when b.kind = 'card' and b.lg is null and b.lim is not null and b.bal is not null then round((b.lim - b.bal)::numeric, 2) end)
        order by b.kind, b.id), '[]') from b),
    'groups', (select coalesce(jsonb_agg(jsonb_build_object('id', gid, 'limit', glim, 'used', round(gused::numeric, 2),
        'available', case when known and glim is not null then round((glim - gused)::numeric, 2) end,
        'loanPart', round(gloan::numeric), 'purchasesPart', case when known then round(greatest(gused - gloan, 0)::numeric) end)), '[]') from g),
    'totals', jsonb_build_object(
        'bankCash', (select round(coalesce(sum(bal), 0)::numeric, 2) from b where kind in ('bank', 'cash') and coalesce(d->>'grp', 'personal') <> 'family' and bal is not null),
        'family', (select round(coalesce(sum(bal), 0)::numeric, 2) from b where kind in ('bank', 'cash') and d->>'grp' = 'family' and bal is not null),
        'notSet', (select count(*) from b where kind in ('bank', 'cash', 'card') and bal is null),
        'cardUsed', (select round(coalesce(sum(gused), 0)::numeric, 2) from g where known),
        'cardPurchases', (select round(coalesce(sum(greatest(gused - gloan, 0)), 0)::numeric) from g where known),
        'cardLoanPart', (select round(coalesce(sum(gloan), 0)::numeric) from g)),
    'debt', jsonb_build_object(
        'loans', fx->'debt'->'loans',
        'cardPurchases', (select round(coalesce(sum(greatest(gused - gloan, 0)), 0)::numeric) from g where known),
        'people', fx->'debt'->'people',
        'total', coalesce((fx->'debt'->>'loans')::float8, 0) + coalesce((fx->'debt'->>'people')::float8, 0)
               + (select coalesce(sum(greatest(gused - gloan, 0)), 0) from g where known))
  ) into outj;
  return outj;
end $$;
revoke all on function public.abd_accounts(jsonb) from public, anon, authenticated;
grant execute on function public.abd_accounts(jsonb) to service_role;
