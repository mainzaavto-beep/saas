// Сторож: КАЖДЫЙ рубль отчёта реализации WB попадает в прибыль (фикс 19.11.2026).
//
// Зачем. Все прежние сверки прибыли WB (check-profit-canon, -cross, profit-snapshot) сравнивали
// канон с независимым SQL по ТОЙ ЖЕ tenant.wb_order_costs / wb_cabinet_costs — строки, которые
// сборщик туда не положил, не видели обе стороны. Так прожили незамеченными: логистика невыкупов
// (≈428 тыс ₽ за май–ноябрь 2026), «Возмещение издержек по перемещению» с неверным знаком,
// программа лояльности в несобранных полях, «Коррекция продаж», «Обработка товара», «Коррекция
// хранения». Этот сторож сверяет таблицы прибыли с СЫРЫМ отчётом (tenant.wb_finance_report).
//
// Проверки (кабинет, вся история отчёта):
//   1. Покрытие: каждая пара «денежное поле × операция» с ненулевой суммой описана в COVERED
//      (куда идёт в прибыли). Новая операция/поле WB → FAIL с суммой — разобрать и добавить.
//      KNOWN_OPEN — известные, ещё не решённые владельцем: печатаются WARN, не роняют.
//   2. Логистика: Σ wb_order_costs.logistics = Σ delivery_rub отчёта (все операции).
//   3. К перечислению: Σ wb_order_costs.cost_value_pay = Σ ppvz_for_pay «Продажа»+«Коррекция продаж»
//      по srid без возврата (модель: у возвращённого заказа продажа и возврат гасятся в 0).
//      Справочно — возвраты продаж ДО начала отчёта (их продажи в панели нет, возврат тоже не берём).
//   4. Кабинетные статьи: Σ wb_cabinet_costs.amount (кроме ПВЗ — справочная, на выплату не влияет)
//      = Σ полей отчёта по формулам wb_cabinet_costs (хранение, штрафы, удержания, приёмка,
//      перемещение, лояльность, добровольная компенсация).
//
// Запуск: node scripts/check-wb-report-coverage.mjs [--cabinet 1]   (чтение под saas_ro)
// Код выхода: 0 — всё сошлось, 1 — есть FAIL.
import pg from 'pg';
import { readonlyPgConfig } from './lib/pgpass.mjs';

const args = process.argv.slice(2);
const ci = args.indexOf('--cabinet');
const cabinetId = ci >= 0 ? Number(args[ci + 1]) : 1;

const TOL = 0.01;
const fmt = (n) => Number(n || 0).toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const num = (v) => (v === null || v === undefined ? 0 : Number(v));

const like = (pattern) => (op) => new RegExp('^' + pattern.split('%').map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$').test(op);
const ANY = () => true;
const LOYALTY = (op) => /лояльност/.test(op) || op.startsWith('Сумма баллов');

// Поле → [предикат операции, куда идёт]. Описание — для человека, читающего FAIL.
const COVERED = {
  ppvz_for_pay: [
    [(op) => ['Продажа', 'Возврат', 'Коррекция продаж'].includes(op), 'wb_order_costs.cost_value_pay'],
    [(op) => op === 'Добровольная компенсация при возврате', 'wb_cabinet_costs.payout_other'],
  ],
  delivery_rub: [[ANY, 'wb_order_costs.logistics (проверка 2)']],
  storage_fee: [[(op) => ['Хранение', 'Коррекция хранения'].includes(op), 'wb_cabinet_costs.storage']],
  penalty: [[(op) => op === 'Штраф', 'wb_cabinet_costs.penalty']],
  deduction: [[(op) => op === 'Удержание', 'wb_cabinet_costs (reviews/promotion/subscription/deduction_other/payout_other)']],
  acceptance: [[(op) => op === 'Обработка товара', 'wb_cabinet_costs.supply']],
  rebill_logistic_cost: [[like('Возмещение издержек по пере%'), 'wb_cabinet_costs.transport_compensation']],
  cashback_discount: [[LOYALTY, 'wb_cabinet_costs.loyalty_*']],
  cashback_amount: [[LOYALTY, 'wb_cabinet_costs.reviews/loyalty_fee']],
  cashback_commission_change: [[LOYALTY, 'wb_cabinet_costs.loyalty_fee']],
  additional_payment: [],
};
// Известные открытые вопросы (решение владельца не принято) — WARN, не FAIL.
const KNOWN_OPEN = {};
// Строки, исключённые решением владельца отовсюду (19.11.2026: «Выплата по Программе сотрудничества» —
// компенсация WB за прошлый год). Условие = WB_EXCLUDED_ROW_SQL в lib/wbMetrics.js.
const EXCLUDED_SQL = "(supplier_oper_name = 'Корректировка' AND bonus_type_name LIKE '%Программе сотрудничества%')";

const pool = new pg.Pool(readonlyPgConfig());
let failures = 0;
const verdict = (name, ok, detail) => {
  console.log(`${ok ? 'PASS' : 'FAIL'} — ${name}${detail ? `: ${detail}` : ''}`);
  if (!ok) failures++;
};

try {
  console.log(`Сторож покрытия отчёта реализации WB — кабинет ${cabinetId}\n`);
  const q = async (sql) => (await pool.query(sql, [cabinetId])).rows;

  // ── 1. Покрытие ──
  const fields = Object.keys(COVERED);
  const sums = await q(
    `SELECT supplier_oper_name AS op, ${fields.map((f) => `SUM(ABS(COALESCE(${f},0))) AS "${f}"`).join(', ')}
     FROM tenant.wb_finance_report WHERE cabinet_id = $1 AND NOT ${EXCLUDED_SQL} GROUP BY 1 ORDER BY 1`
  );
  const [ex] = await q(
    `SELECT count(*) AS n, COALESCE(SUM(additional_payment),0) AS s FROM tenant.wb_finance_report
     WHERE cabinet_id = $1 AND ${EXCLUDED_SQL}`
  );
  console.log(`  ℹ️ исключено решением владельца (компенсация WB за прошлый год): ${ex.n} строк, ${fmt(ex.s)} ₽`);
  const uncovered = [];
  for (const r of sums) {
    const op = r.op || '(пусто)';
    for (const f of fields) {
      const v = num(r[f]);
      if (v < 0.005) continue;
      if (COVERED[f].some(([pred]) => pred(op))) continue;
      const known = KNOWN_OPEN[f] && KNOWN_OPEN[f][op];
      if (known) console.log(`WARN — ${f} × «${op}»: Σ|сумм| = ${fmt(v)} — ${known}`);
      else uncovered.push(`${f} × «${op}»: Σ|сумм| = ${fmt(v)}`);
    }
  }
  verdict('покрытие: каждое денежное поле каждой операции отчёта учтено в прибыли', uncovered.length === 0,
    uncovered.length ? `не учтено ${uncovered.length}:\n    ` + uncovered.join('\n    ') : 'непокрытых пар нет');

  // ── 2. Логистика ──
  const [lg] = await q(
    `SELECT (SELECT COALESCE(SUM(logistics),0) FROM tenant.wb_order_costs WHERE cabinet_id = $1) AS oc,
            (SELECT COALESCE(SUM(delivery_rub),0) FROM tenant.wb_finance_report WHERE cabinet_id = $1) AS rep`
  );
  verdict('Σ wb_order_costs.logistics = Σ delivery_rub отчёта', Math.abs(num(lg.oc) - num(lg.rep)) <= TOL,
    `прибыль=${fmt(lg.oc)}, отчёт=${fmt(lg.rep)}, Δ=${fmt(num(lg.oc) - num(lg.rep))}`);

  // ── 3. К перечислению ──
  const [pp] = await q(
    `WITH s AS (
       SELECT srid,
              bool_or(supplier_oper_name = 'Возврат') AS has_ret,
              bool_or(supplier_oper_name = 'Продажа') AS has_sale,
              SUM(ppvz_for_pay) FILTER (WHERE supplier_oper_name IN ('Продажа','Коррекция продаж')) AS sale,
              SUM(ppvz_for_pay) FILTER (WHERE supplier_oper_name = 'Возврат') AS ret
       FROM tenant.wb_finance_report WHERE cabinet_id = $1 AND srid IS NOT NULL GROUP BY srid)
     SELECT (SELECT COALESCE(SUM(cost_value_pay),0) FROM tenant.wb_order_costs WHERE cabinet_id = $1) AS oc,
            COALESCE(SUM(sale) FILTER (WHERE NOT has_ret),0) AS rep,
            COALESCE(SUM(ret) FILTER (WHERE has_ret AND NOT has_sale),0) AS ret_outside,
            COUNT(*) FILTER (WHERE has_ret AND NOT has_sale) AS n_outside
     FROM s`
  );
  verdict('Σ wb_order_costs.cost_value_pay = Σ ppvz_for_pay продаж (+коррекций) без возврата',
    Math.abs(num(pp.oc) - num(pp.rep)) <= TOL, `прибыль=${fmt(pp.oc)}, отчёт=${fmt(pp.rep)}, Δ=${fmt(num(pp.oc) - num(pp.rep))}`);
  console.log(`  ℹ️ возвраты продаж до начала отчёта (продажи в панели нет — возврат не берём): ${pp.n_outside} шт, ${fmt(pp.ret_outside)} ₽`);

  // ── 4. Кабинетные статьи ──
  const [cc] = await q(
    `SELECT (SELECT COALESCE(SUM(amount),0) FROM tenant.wb_cabinet_costs
              WHERE cabinet_id = $1 AND cost_type <> 'pvz_compensation') AS cc,
            (SELECT COALESCE(SUM(COALESCE(storage_fee,0) + COALESCE(penalty,0) + COALESCE(deduction,0)
                                + COALESCE(acceptance,0) + COALESCE(rebill_logistic_cost,0)), 0)
                  + COALESCE(SUM(CASE WHEN supplier_oper_name LIKE '%лояльност%' OR supplier_oper_name LIKE 'Сумма баллов%'
                                      THEN (CASE WHEN doc_type_name = 'Возврат' THEN -1 ELSE 1 END)
                                           * (COALESCE(cashback_amount,0) + COALESCE(cashback_commission_change,0) - COALESCE(cashback_discount,0))
                                      ELSE 0 END), 0)
                  + COALESCE(SUM(CASE WHEN supplier_oper_name = 'Добровольная компенсация при возврате'
                                      THEN (CASE WHEN doc_type_name = 'Возврат' THEN 1 ELSE -1 END) * COALESCE(ppvz_for_pay,0)
                                      ELSE 0 END), 0)
             FROM tenant.wb_finance_report WHERE cabinet_id = $1) AS rep`
  );
  verdict('Σ wb_cabinet_costs (без ПВЗ) = Σ кабинетных полей отчёта', Math.abs(num(cc.cc) - num(cc.rep)) <= TOL,
    `прибыль=${fmt(cc.cc)}, отчёт=${fmt(cc.rep)}, Δ=${fmt(num(cc.cc) - num(cc.rep))}`);

  console.log(failures ? `\nFAIL — ${failures} проверк(и) не сошлись: рубли отчёта WB мимо прибыли.` : '\nALL PASS — каждый рубль отчёта WB учтён в прибыли.');
} catch (e) {
  console.error('ERROR', e);
  failures++;
} finally {
  await pool.end();
}
process.exit(failures ? 1 : 0);
