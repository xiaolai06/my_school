import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  LEDGER_EXPENSE_CATEGORIES, LEDGER_INCOME_CATEGORIES, SHOP_EXPENSE_CATEGORIES, SHOP_INCOME_CATEGORIES,
  ledgerBudgetMatches, ledgerBudgetInputSchema, ledgerEntryInputSchema, ledgerShopInputSchema, parseLedgerMoney,
  LEDGER_CURRENCIES, ledgerConvertToCny, ledgerCurrencyInfo, formatLedgerAmount, type LedgerCurrency,
  type LedgerBudget, type LedgerBudgetInput, type LedgerEntry, type LedgerEntryInput, type LedgerShop, type LedgerShopInput, type LedgerWorkspace,
} from '@orulink/shared';
import { ApiRequestError } from '@/lib/http';
import { useLedgerClient } from './context';
import { IconCheck, IconPlus } from '@/components/Icons';
import { LedgerDatePicker, LedgerField, LedgerModal, LedgerSelect, LedgerTags } from './controls';
import { budgetInput, inputMoney, monthRange, ruleLabel, shopInput, today } from './model';
import styles from './LedgerPage.module.css';

/** 表单重试复用同一键；内容改变后才换键。即使请求超时也不会二次记账。 */
export function useLedgerMutation() {
  const client = useLedgerClient();
  const request = useRef<{ signature: string; key: string } | null>(null); const lock = useRef(false);
  const lifetime = useRef(new AbortController());
  useEffect(() => { lifetime.current = new AbortController(); return () => lifetime.current.abort(); }, []);
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const submit = async (path: string, body: unknown, method: 'POST' | 'PATCH' | 'DELETE', saved: () => void) => {
    if (lock.current) return;
    const signature = JSON.stringify([path, method, body]);
    if (request.current?.signature !== signature) request.current = { signature, key: `ledger_${crypto.randomUUID()}` };
    lock.current = true; setBusy(true); setError('');
    try {
      await client.request(path, { method, body, headers: { 'Idempotency-Key': request.current.key }, signal: AbortSignal.any([lifetime.current.signal, AbortSignal.timeout(15_000)]) });
      if (lifetime.current.signal.aborted) return;
      saved();
    } catch (cause) {
      if (lifetime.current.signal.aborted) return;
      setError(cause instanceof ApiRequestError && cause.status === 0 ? '网络中断，保存结果尚未确认。保持当前内容重试，不会重复记账。' : cause instanceof ApiRequestError && cause.status === 409 ? `${cause.message}；请关闭弹框并刷新后再编辑。` : cause instanceof Error && cause.name === 'TimeoutError' ? '请求超时，结果尚未确认。保持当前内容重试，不会重复记账。' : cause instanceof Error ? cause.message : '保存失败，请重试');
    } finally { lock.current = false; if (!lifetime.current.signal.aborted) setBusy(false); }
  };
  return { busy, error, setError, submit };
}
function Actions({ busy, onClose, label = '保存', error }: { busy: boolean; onClose: () => void; label?: string; error: string }) {
  return <>{error && <p className={styles.formError} role="alert">{error}</p>}<div className={styles.formActions}><button type="button" className={styles.secondaryButton} data-module-button="secondary" disabled={busy} onClick={onClose}>取消</button><button type="submit" className={styles.primaryButton} data-module-button="primary" disabled={busy}><IconCheck size={17} />{busy ? '正在保存…' : label}</button></div></>;
}

export function EntryForm({ entry, initialType = 'expense', initialShopId = null, initialBudget, workspace, onClose, onSaved }: { entry?: LedgerEntry; initialType?: 'income' | 'expense'; initialShopId?: string | null; initialBudget?: LedgerBudget; workspace: LedgerWorkspace; onClose: () => void; onSaved: () => void }) {
  const seeds: LedgerBudget[] = []; let seed = initialBudget;
  while (seed && !seeds.some(b => b.id === seed?.id)) { seeds.push(seed); seed = workspace.budgets.find(b => b.id === seed?.parentId); }
  const seedDate = initialBudget ? today() < initialBudget.startDate ? initialBudget.startDate : today() > initialBudget.endDate ? initialBudget.endDate : today() : today();
  const [type, setType] = useState<LedgerEntryInput['type']>(entry?.type ?? initialType); const [shopId, setShopId] = useState<string | null>(entry?.shopId ?? initialShopId);
  const [currency,setCurrency] = useState<LedgerCurrency>(entry?.currency ?? 'CNY'); const [exchangeRate,setExchangeRate] = useState(entry?.exchangeRate ?? '');
  const [amount, setAmount] = useState(entry ? inputMoney(entry.amountMinor,entry.currency) : ''); const [date, setDate] = useState(entry?.occurredOn ?? seedDate);
  const [time, setTime] = useState(entry ? new Date(Date.parse(entry.occurredAt) + 8 * 3_600_000).toISOString().slice(11,16) : new Date(Date.now() + 8 * 3_600_000).toISOString().slice(11,16));
  const [category, setCategory] = useState<LedgerEntry['category']>(entry?.category ?? seeds.find(b => b.rule === 'category')?.categories[0] ?? (initialShopId ? initialType === 'income' ? '商品销售' : '进货采购' : initialType === 'income' ? '生活费' : '餐饮'));
  const [note, setNote] = useState(entry?.note ?? ''); const [tags, setTags] = useState(entry?.tags ?? [...new Set(seeds.filter(b => b.rule === 'tag').flatMap(b => b.tags.slice(0,1)))]); const [manual, setManual] = useState(entry?.manualBudgetIds ?? seeds.filter(b => b.rule === 'manual').map(b => b.id));
  const [accountId, setAccountId] = useState(entry?.accountId ?? workspace.accounts[0]?.id ?? ''); const mutation = useLedgerMutation();
  const categories: readonly LedgerEntry['category'][] = shopId ? type === 'income' ? SHOP_INCOME_CATEGORIES : SHOP_EXPENSE_CATEGORIES : type === 'income' ? LEDGER_INCOME_CATEGORIES : LEDGER_EXPENSE_CATEGORIES;
  const changeContext = (nextType: typeof type, nextShop: string | null) => {
    const valid = nextShop ? nextType === 'income' ? SHOP_INCOME_CATEGORIES : SHOP_EXPENSE_CATEGORIES : nextType === 'income' ? LEDGER_INCOME_CATEGORIES : LEDGER_EXPENSE_CATEGORIES;
    setType(nextType); setShopId(nextShop); if (!(valid as readonly string[]).includes(category)) setCategory(valid[0]); setManual([]);
  };
  const map = new Map(workspace.budgets.map(b => [b.id, b]));
  const candidate = { type, occurredOn: date, shopId, category, tags, manualBudgetIds: manual };
  const automatic = workspace.budgets.filter(b => b.rule !== 'manual' && ledgerBudgetMatches(candidate, b, map));
  const manualChoices = workspace.budgets.filter(b => b.rule === 'manual' && ledgerBudgetMatches({ ...candidate, manualBudgetIds: [...manual, b.id] }, b, map));
  const save = (event: FormEvent) => {
    event.preventDefault(); const amountMinor = parseLedgerMoney(amount,currency); if (amountMinor === null) { mutation.setError(currency==='JPY'?'日元金额须为大于 0 的整数，不使用小数':'请输入大于 0、最多两位小数的有效原币金额'); return; }
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) { mutation.setError('时间须为 HH:mm，例如 12:30'); return; }
    const unchangedTime = entry && date === entry.occurredOn && time === new Date(Date.parse(entry.occurredAt) + 8 * 3_600_000).toISOString().slice(11,16);
    const occurredAt = unchangedTime ? entry.occurredAt : new Date(`${date}T${time}:00+08:00`).toISOString();
    const parsed = ledgerEntryInputSchema.safeParse({ type, amountMinor, currency, exchangeRate: currency==='CNY'?null:exchangeRate, occurredAt, category, note, tags, shopId, manualBudgetIds: manual, ...(accountId ? { accountId } : {}) });
    if (!parsed.success) { mutation.setError(parsed.error.issues[0]?.message ?? '请检查表单'); return; }
    void mutation.submit(`/api/v1/ledger/transactions${entry ? `/${entry.id}` : ''}`, { ...parsed.data, ...(entry ? { expectedVersion: entry.version } : {}) }, entry ? 'PATCH' : 'POST', onSaved);
  };
  const original = parseLedgerMoney(amount,currency); const base = original===null?null:ledgerConvertToCny(original,currency,currency==='CNY'?null:exchangeRate);
  return <LedgerModal title={entry ? '编辑收支' : '记一笔'} description="原币金额保留，收支合计以人民币计算。" onClose={onClose} busy={mutation.busy}>
    <form onSubmit={save} className={styles.form} aria-busy={mutation.busy}><fieldset disabled={mutation.busy} className={styles.formFields}>
      <div className={styles.entryType} role="group" aria-label="收支类型"><button type="button" aria-pressed={type === 'expense'} className={type === 'expense' ? styles.typeActive : ''} onClick={() => changeContext('expense', shopId)}>支出</button><button type="button" aria-pressed={type === 'income'} className={type === 'income' ? styles.typeActive : ''} onClick={() => changeContext('income', shopId)}>收入</button></div>
      <div className={styles.entryAmountRow}><LedgerField label="记账币种"><LedgerSelect label="记账币种" value={currency} options={LEDGER_CURRENCIES.map(c=>({value:c.code,label:`${c.name} ${c.code}`}))} onChange={value=>{const code=value as LedgerCurrency;setCurrency(code);setExchangeRate('');}}/></LedgerField>
        <div className={styles.amountInput}><span>{ledgerCurrencyInfo(currency).symbol}</span><input aria-label="金额" autoFocus inputMode={currency==='JPY'?'numeric':'decimal'} placeholder={currency==='JPY'?'0':'0.00'} value={amount} maxLength={12} onChange={event => {setAmount(event.target.value);mutation.setError('');}} /><small>{currency}</small></div></div>
      {currency!=='CNY'&&<div className={styles.exchangeRow}><LedgerField label={`1 ${currency} 折合人民币`} hint="填写实际记账汇率，最多六位小数。"><input className={styles.input} aria-label="记账汇率" inputMode="decimal" placeholder="例如 7.20" value={exchangeRate} maxLength={12} onChange={e=>{setExchangeRate(e.target.value);mutation.setError('');}}/></LedgerField><div className={styles.conversionPreview}><span>折算人民币</span><strong>{base===null?'等待有效汇率':formatLedgerAmount(base)}</strong></div></div>}
      {initialBudget && (today() < initialBudget.startDate || today() > initialBudget.endDate) && <p className={styles.dateWarning}>这份预算不包含今天，发生日期已预填为 {seedDate}。请核对实际发生日期后再保存。</p>}
      <div className={styles.formGrid}>
        <LedgerField label="账目归属"><LedgerSelect label="账目归属" value={shopId ?? 'personal'} options={[{ value: 'personal', label: '个人生活' }, ...workspace.shops.filter(s => !s.archived || s.id === entry?.shopId).map(shop => ({ value: shop.id, label: `${shop.name}${shop.archived ? '（已归档）' : ''}` }))]} onChange={value => changeContext(type, value === 'personal' ? null : value)} /></LedgerField>
        <LedgerField label="账户"><LedgerSelect label="账户" value={accountId} options={workspace.accounts.length ? workspace.accounts.map(a => ({ value: a.id, label: a.name })) : [{ value: '', label: '日常账户（首次保存时创建）' }]} onChange={setAccountId} /></LedgerField>
        <LedgerField label="发生日期"><LedgerDatePicker label="发生日期" value={date} onChange={setDate} /></LedgerField>
        <LedgerField label="时间 · 北京时间"><input className={styles.input} aria-label="发生时间" value={time} placeholder="12:30" maxLength={5} inputMode="numeric" onChange={e => setTime(e.target.value)} /></LedgerField>
        <LedgerField label="类别" wide><div className={styles.categoryChoices}>{categories.map(value => <button key={value} type="button" className={value === category ? styles.choiceActive : ''} aria-pressed={value === category} onClick={() => setCategory(value)}>{value}</button>)}</div></LedgerField>
        <LedgerField label="标签" wide hint="可添加多个标签，同类支出自动计入对应预算。"><LedgerTags value={tags} onChange={setTags} suggestions={['饮食', '日常', '学习', '旅行', ...workspace.tags]} /></LedgerField>
        <LedgerField label="计入预算" wide><div className={styles.budgetBinding}>{type==='income'?<><p>收入不占用支出预算</p><small>按相同的币种和汇率规则计入收入与期间净结余。</small></>:<>
          <p>自动计入{automatic.length ? '' : '：暂无匹配预算'}</p><div className={styles.chips}>{automatic.map(b => <span key={b.id} className={styles.autoBudget}><IconCheck size={13} />{b.name}</span>)}</div>
          {!!manualChoices.length && <><p>专项预算 · 可选绑定</p><div className={styles.categoryChoices}>{manualChoices.map(b => <button type="button" key={b.id} aria-pressed={manual.includes(b.id)} className={manual.includes(b.id) ? styles.choiceActive : ''} onClick={() => setManual(prev => prev.includes(b.id) ? prev.filter(id => id !== b.id) : [...prev, b.id])}>{manual.includes(b.id) ? <IconCheck size={14} /> : <IconPlus size={14} />}{b.name}</button>)}</div></>}
          {!!manual.filter(id => !manualChoices.some(b => b.id === id)).length && <button type="button" className={styles.dangerText} onClick={() => setManual(prev => prev.filter(id => manualChoices.some(b => b.id === id)))}>清除不符合新日期 / 规则的绑定</button>}
          <small>每个预算只计一次；不同预算可同时包含这笔记录，不会重复记账。</small>
        </>}</div></LedgerField>
        <LedgerField label="备注" wide><textarea className={styles.textarea} aria-label="备注" value={note} maxLength={300} rows={2} placeholder="例如：和室友的午饭、兼职结算…" onChange={event => setNote(event.target.value)} /></LedgerField>
      </div>
    </fieldset><Actions busy={mutation.busy} onClose={onClose} error={mutation.error} label={entry ? '保存修改' : `保存${type === 'expense' ? '支出' : '收入'}`} /></form>
  </LedgerModal>;
}

export function BudgetForm({ budget, parent, initialShopId, workspace, onClose, onSaved }: { budget?: LedgerBudget; parent?: LedgerBudget; initialShopId?: string; workspace: LedgerWorkspace; onClose: () => void; onSaved: () => void }) {
  const range = monthRange();
  const [form, setForm] = useState<LedgerBudgetInput>(budget ? budgetInput(budget) : { name: '', amountMinor: 0, startDate: parent?.startDate ?? range[0], endDate: parent?.endDate ?? range[1], rule: 'all', categories: [], tags: [], scope: parent?.scope ?? (initialShopId ? 'shop' : 'personal'), shopId: parent?.shopId ?? initialShopId ?? null, parentId: parent?.id ?? null, note: '' });
  const [amount, setAmount] = useState(budget ? inputMoney(budget.amountMinor) : ''); const mutation = useLedgerMutation();
  const patch = (value: Partial<LedgerBudgetInput>) => setForm(old => ({ ...old, ...value }));
  const save = (event: FormEvent) => {
    event.preventDefault(); const amountMinor = parseLedgerMoney(amount); if (amountMinor === null) { mutation.setError('请输入有效的预算金额，最多两位小数'); return; }
    const parsed = ledgerBudgetInputSchema.safeParse({ ...form, amountMinor });
    if (!parsed.success) { mutation.setError(parsed.error.issues[0]?.message ?? '请检查预算条件'); return; }
    void mutation.submit(`/api/v1/ledger/budgets${budget ? `/${budget.id}` : ''}`, { ...parsed.data, ...(budget ? { expectedVersion: budget.version } : {}) }, budget ? 'PATCH' : 'POST', onSaved);
  };
  const templates = [{ name: '本月总支出', rule: 'all' as const, tags: [] }, { name: '本月餐饮', rule: 'category' as const, tags: [] }, { name: '饮食标签预算', rule: 'tag' as const, tags: ['饮食'] }, { name: '旅行专项', rule: 'manual' as const, tags: [] }];
  const availableCategories = form.scope === 'shop' ? SHOP_EXPENSE_CATEGORIES : form.scope === 'personal' ? LEDGER_EXPENSE_CATEGORIES : [...LEDGER_EXPENSE_CATEGORIES, ...SHOP_EXPENSE_CATEGORIES];
  return <LedgerModal title={budget ? '编辑预算' : parent ? '新增预算项目' : '新建预算'} description="设定额度、期间和支出范围。" onClose={onClose} busy={mutation.busy}>
    <form className={styles.form} onSubmit={save}><fieldset className={styles.formFields} disabled={mutation.busy}>
      {!budget && !parent && !initialShopId && <div className={styles.templates}>{templates.map(template => <button key={template.name} type="button" onClick={() => { patch({ name: template.name, rule: template.rule, tags: template.tags, categories: template.rule === 'category' ? ['餐饮'] : [], scope: 'personal', shopId: null, startDate: range[0], endDate: range[1] }); }}>{template.name}</button>)}</div>}
      <div className={styles.formGrid}>
        <LedgerField label="预算名称"><input autoFocus className={styles.input} aria-label="预算名称" placeholder="例如：本月生活预算" value={form.name} maxLength={40} onChange={e => patch({ name: e.target.value })} /></LedgerField>
        <LedgerField label="预算额度 · 元"><input className={styles.input} aria-label="预算额度" inputMode="decimal" placeholder="例如：2000.00" value={amount} maxLength={11} onChange={e => setAmount(e.target.value)} /></LedgerField>
        <LedgerField label="开始日期"><LedgerDatePicker label="预算开始日期" value={form.startDate} onChange={startDate => patch({ startDate })} /></LedgerField>
        <LedgerField label="结束日期"><LedgerDatePicker label="预算结束日期" value={form.endDate} onChange={endDate => patch({ endDate })} /></LedgerField>
        <LedgerField label="账目范围"><LedgerSelect label="预算账目范围" value={form.scope === 'shop' ? form.shopId ?? '' : form.scope} options={[{ value: 'personal', label: '个人生活' }, { value: 'all', label: '个人 + 全部店铺' }, ...workspace.shops.map(s => ({ value: s.id, label: s.name }))]} onChange={value => patch({ scope: value === 'personal' || value === 'all' ? value : 'shop', shopId: value === 'personal' || value === 'all' ? null : value, categories: [] })} /></LedgerField>
        <LedgerField label="所属预算"><LedgerSelect label="所属预算" value={form.parentId ?? ''} options={[{ value: '', label: '无 · 独立预算' }, ...workspace.budgets.filter(b => {
          let current: LedgerBudget | undefined = b; const seen = new Set<string>(); while (current && !seen.has(current.id)) { if (current.id === budget?.id) return false; seen.add(current.id); current = workspace.budgets.find(p => p.id === current?.parentId); } return true;
        }).map(b => ({ value: b.id, label: b.name }))]} onChange={value => { const p = workspace.budgets.find(b => b.id === value); patch({ parentId: value || null, ...(p ? { startDate: p.startDate, endDate: p.endDate, scope: p.scope, shopId: p.shopId } : {}) }); }} /></LedgerField>
        <LedgerField label="包含哪些支出" wide><div className={styles.ruleChoices}>{([['all','全部支出','期间内自动计入'],['category','按类别','匹配任一所选类别'],['tag','按标签','匹配任一所选标签'],['manual','专项绑定','记账时手动选择']] as const).map(([rule,label,hint]) => <button key={rule} type="button" aria-pressed={form.rule === rule} className={form.rule === rule ? styles.choiceActive : ''} onClick={() => patch({ rule, categories: [], tags: [] })}><strong>{label}</strong><small>{hint}</small></button>)}</div></LedgerField>
        {form.rule === 'category' && <LedgerField label="支出类别" wide><div className={styles.categoryChoices}>{availableCategories.map(category => <button key={category} type="button" aria-pressed={form.categories.includes(category)} className={form.categories.includes(category) ? styles.choiceActive : ''} onClick={() => patch({ categories: form.categories.includes(category) ? form.categories.filter(c => c !== category) : [...form.categories, category] })}>{category}</button>)}</div></LedgerField>}
        {form.rule === 'tag' && <LedgerField label="匹配标签" wide><LedgerTags label="预算标签" value={form.tags} onChange={tags => patch({ tags })} suggestions={['饮食', '学习', '日常', ...workspace.tags]} /></LedgerField>}
        <div className={`${styles.ruleNote} ${styles.fieldWide}`}><IconCheck size={17} /><p>{form.rule === 'all' ? '期间内的每一笔支出都会自动计入，不受类别和标签影响。' : form.rule === 'manual' ? '仅计入记账时明确绑定的支出；相关项目支出也会计入所属预算。' : '日期、范围同时满足，且匹配任一所选条件时自动计入。'}{form.parentId ? ' 此项目同时遵循所属预算的范围。' : ''} 已记录的符合条件支出同样计入。</p></div>
        <LedgerField label="备注" wide><textarea className={styles.textarea} aria-label="预算备注" value={form.note} maxLength={300} rows={2} placeholder="给这份预算留一句提醒" onChange={e => patch({ note: e.target.value })} /></LedgerField>
      </div>
    </fieldset><Actions busy={mutation.busy} onClose={onClose} error={mutation.error} label={budget ? '保存修改' : '创建预算'} /></form>
  </LedgerModal>;
}

export function ShopForm({ shop, onClose, onSaved }: { shop?: LedgerShop; onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState<LedgerShopInput>(shop ? shopInput(shop) : { name: '', description: '', kind: 'goods', color: 'blue', archived: false }); const mutation = useLedgerMutation();
  const save = (event: FormEvent) => {
    event.preventDefault(); const parsed = ledgerShopInputSchema.safeParse(form); if (!parsed.success) { mutation.setError(parsed.error.issues[0]?.message ?? '请检查店铺信息'); return; }
    void mutation.submit(`/api/v1/ledger/shops${shop ? `/${shop.id}` : ''}`, { ...parsed.data, ...(shop ? { expectedVersion: shop.version } : {}) }, shop ? 'PATCH' : 'POST', onSaved);
  };
  return <LedgerModal title={shop ? '编辑店铺' : '创建我的小店'} description="为校园摆摊、手作、二手售卖或技能服务，单独记一本经营账。" onClose={onClose} busy={mutation.busy}>
    <form className={styles.form} onSubmit={save}><fieldset className={styles.formFields} disabled={mutation.busy}><div className={styles.formGrid}>
      <LedgerField label="店铺名称" wide><input autoFocus className={styles.input} aria-label="店铺名称" maxLength={40} placeholder="例如：小林的手作摊" value={form.name} onChange={e => setForm(old => ({ ...old, name: e.target.value }))} /></LedgerField>
      <LedgerField label="经营类型" wide><div className={styles.ruleChoices}>{([['goods','商品经营'],['service','服务经营'],['mixed','综合经营']] as const).map(([kind,label]) => <button key={kind} type="button" aria-pressed={form.kind === kind} className={form.kind === kind ? styles.choiceActive : ''} onClick={() => setForm(old => ({ ...old, kind }))}>{label}</button>)}</div></LedgerField>
      <LedgerField label="店铺颜色" wide><div className={styles.colorChoices}>{(['blue','green','orange','purple'] as const).map(color => <button key={color} type="button" data-color={color} aria-label={{ blue: '蓝色', green: '绿色', orange: '橙色', purple: '紫色' }[color]} aria-pressed={form.color === color} onClick={() => setForm(old => ({ ...old, color }))}>{form.color === color && <IconCheck size={18} />}</button>)}</div></LedgerField>
      <LedgerField label="店铺说明" wide><textarea className={styles.textarea} aria-label="店铺说明" maxLength={300} rows={3} placeholder="经营内容、渠道或需要记住的事情" value={form.description} onChange={e => setForm(old => ({ ...old, description: e.target.value }))} /></LedgerField>
      {shop && <div className={styles.fieldWide}><button type="button" className={styles.toggleRow} role="switch" aria-checked={form.archived} onClick={() => setForm(old => ({ ...old, archived: !old.archived }))}><span><strong>归档店铺</strong><small>保留历史流水和统计，不再新增经营收支</small></span><i className={form.archived ? styles.switchOn : ''}><b /></i></button></div>}
      <div className={`${styles.ruleNote} ${styles.fieldWide}`}><p>店铺只是账目归属，收入与花费各记一次。净收益 = 已记录经营收入 − 已记录经营支出；不包含库存估值、应收款或自动收付款。</p></div>
    </div></fieldset><Actions busy={mutation.busy} onClose={onClose} error={mutation.error} label={shop ? '保存修改' : '创建店铺'} /></form>
  </LedgerModal>;
}

export function DeleteForm({ target, onClose, onSaved }: { target: { kind: 'transactions' | 'budgets' | 'shops'; entity: LedgerEntry | LedgerBudget | LedgerShop }; onClose: () => void; onSaved: () => void }) {
  const mutation = useLedgerMutation(); const label = target.kind === 'transactions' ? '这笔收支' : target.kind === 'budgets' ? '这个预算' : '这家店铺';
  return <LedgerModal title={`删除${label}`} compact onClose={onClose} busy={mutation.busy}><form className={styles.form} onSubmit={e => { e.preventDefault(); void mutation.submit(`/api/v1/ledger/${target.kind}/${target.entity.id}`, { expectedVersion: target.entity.version }, 'DELETE', onSaved); }}>
    <p className={styles.deleteCopy}>{target.kind === 'transactions' ? '删除后，所有相关预算、收支统计和店铺净收益都会重新计算。此操作不可撤销。' : target.kind === 'budgets' ? `删除预算不会删除流水，只解除专项绑定。${'spentMinor' in target.entity ? `当前规则：${ruleLabel(target.entity)}。` : ''} 有预算项目时需先移出或删除这些项目。` : '只有没有流水和预算的空店铺可以删除；已有历史的店铺请使用“归档”。'}</p>
    <Actions busy={mutation.busy} onClose={onClose} error={mutation.error} label="确认删除" />
  </form></LedgerModal>;
}
