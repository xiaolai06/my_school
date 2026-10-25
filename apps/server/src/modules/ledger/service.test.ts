import assert from 'node:assert/strict';
import { describe, it, type TestContext } from 'node:test';
import { isLedgerDate, ledgerEntryInputSchema, ledgerFilterSchema, parseLedgerMoney, type LedgerBudgetInput, type LedgerEntryInput } from '@orulink/shared';
import { apiError, authFixture } from '../../test-support/auth.js';
import { LedgerService } from './service.js';

const transaction = (values: Partial<LedgerEntryInput> = {}) => ({ type: 'expense', amountMinor: 1850, occurredAt: '2030-01-10T04:00:00Z', category: '餐饮', ...values });
const budget = (values: Partial<LedgerBudgetInput> = {}) => ({ name: '一月生活预算', amountMinor: 10000, startDate: '2030-01-01', endDate: '2030-01-31', rule: 'all', ...values });
const filter = (values: Record<string, unknown> = {}) => ledgerFilterSchema.parse({ startDate: '2030-01-01', endDate: '2030-01-31', ...values });
function setup(t: TestContext) { const fixture = authFixture(t); const owner = fixture.seedUser().id; const other = fixture.seedUser(2).id; return { ...fixture, owner, other, service: new LedgerService(fixture.database, fixture.now) }; }

describe('Ledger 金额、日期与接口严格校验', () => {
  it('十进制字符串转整数分，没有浮点误差', () => {
    for (const [text, expected] of [['0.29',29],['18.5',1850],['1000000.00',100000000],['001.01',101]] as const) assert.equal(parseLedgerMoney(text), expected);
    for (const text of ['0','-1','1e3','1.001','1000000.01','NaN','Infinity','0x10','']) assert.equal(parseLedgerMoney(text), null);
  });
  it('非法日期、金额、未知字段与过长范围被拒绝', () => {
    for (const value of [0,-1,18.5,100000001]) assert.equal(ledgerEntryInputSchema.safeParse(transaction({ amountMinor: value })).success, false);
    for (const value of ['2030-02-30','2030-13-01','1999-12-31','2101-01-01']) assert.equal(isLedgerDate(value), false);
    assert.equal(isLedgerDate('2028-02-29'), true);
    assert.equal(ledgerEntryInputSchema.safeParse({ ...transaction(), ownerUserId: 'someone' }).success, false);
    assert.equal(ledgerEntryInputSchema.safeParse(transaction({ occurredAt: 'not-a-date' })).success, false);
    assert.equal(ledgerFilterSchema.safeParse({ startDate: '2030-01-01', endDate: '2031-01-02' }).success, false);
    assert.equal(ledgerEntryInputSchema.safeParse(transaction({ occurredAt: '1999-12-31T16:00:00Z' })).success, true);
  });
});

describe('Ledger 收支与自动预算', () => {
  it('空账本无演示流水；第一笔创建日常账户；余额等于真实分录', t => {
    const f = setup(t); assert.equal(f.service.summary(f.owner, filter()).count, 0); assert.deepEqual(f.service.accounts(f.owner), []);
    const entry = f.service.createEntry(f.owner, transaction()); assert.equal(entry.amountMinor, 1850); assert.equal(entry.ownerUserId, f.owner);
    f.service.createEntry(f.owner, transaction({ type: 'income', category: '生活费', amountMinor: 5000 }));
    assert.equal(f.service.accounts(f.owner).length, 1); assert.equal(f.service.accounts(f.owner)[0]?.balanceMinor, 3150);
  });
  it('总预算、类别子预算与多个标签同时匹配，每个预算仅计一次', t => {
    const f = setup(t); const root = f.service.createBudget(f.owner, budget());
    const food = f.service.createBudget(f.owner, budget({ name: '餐饮预算', rule: 'category', categories: ['餐饮'], parentId: root.id }));
    const tags = f.service.createBudget(f.owner, budget({ name: '饮食标签', rule: 'tag', tags: ['饮食','日常'], parentId: food.id }));
    const entry = f.service.createEntry(f.owner, transaction({ tags: ['饮食','日常','饮食'] }));
    assert.deepEqual(new Set(entry.budgetIds), new Set([root.id,food.id,tags.id]));
    for (const value of f.service.budgets(f.owner)) { assert.equal(value.spentMinor,1850); assert.equal(value.entryCount,1); }
    assert.equal(f.service.summary(f.owner,filter()).expenseMinor,1850); assert.deepEqual(entry.tags,['饮食','日常']);
  });
  it('全量规则覆盖所有类别；收入与期间外支出不占预算', t => {
    const f = setup(t); f.service.createBudget(f.owner, budget());
    f.service.createEntry(f.owner, transaction({ category: '交通', amountMinor: 2900 }));
    f.service.createEntry(f.owner, transaction({ type: 'income', category: '生活费' }));
    f.service.createEntry(f.owner, transaction({ occurredAt: '2030-02-01T04:00:00Z' }));
    assert.equal(f.service.budgets(f.owner)[0]?.spentMinor,2900);
  });
  it('北京时间跨月：1月31日UTC16点归2月，预算首尾日期均包含', t => {
    const f = setup(t); const b = f.service.createBudget(f.owner,budget());
    f.service.createEntry(f.owner,transaction({ occurredAt:'2029-12-31T16:00:00Z' }));
    f.service.createEntry(f.owner,transaction({ occurredAt:'2030-01-31T15:59:59Z' }));
    const outside = f.service.createEntry(f.owner,transaction({ occurredAt:'2030-01-31T16:00:00Z' }));
    assert.equal(outside.occurredOn,'2030-02-01'); assert.equal(f.service.budgets(f.owner).find(v => v.id === b.id)?.spentMinor,3700);
  });
  it('历史流水自动归集；修改金额/标签/期间、删除后实时重算', t => {
    const f = setup(t); const first = f.service.createEntry(f.owner,transaction({ tags:['饮食'] }));
    const all = f.service.createBudget(f.owner,budget()); const tag = f.service.createBudget(f.owner,budget({ name:'标签',rule:'tag',tags:['饮食'] }));
    assert.equal(all.spentMinor,1850); assert.equal(tag.spentMinor,1850);
    const second = f.service.updateEntry(f.owner,first.id,{ ...transaction({ amountMinor:2000,tags:[] }), expectedVersion:first.version });
    assert.equal(f.service.budgets(f.owner).find(v => v.id === tag.id)?.spentMinor,0);
    assert.equal(f.service.budgets(f.owner).find(v => v.id === all.id)?.spentMinor,2000);
    const third = f.service.updateEntry(f.owner,first.id,{ ...transaction({ amountMinor:2000,occurredAt:'2030-02-01T01:00:00Z' }), expectedVersion:second.version });
    assert.equal(f.service.budgets(f.owner)[0]?.spentMinor,0);
    f.service.deleteEntry(f.owner,third.id,third.version); assert.equal(f.service.accounts(f.owner)[0]?.balanceMinor,0);
  });
  it('子规则继承父规则，不能绕过父类别/标签约束', t => {
    const f = setup(t); const parent = f.service.createBudget(f.owner,budget({ rule:'category',categories:['餐饮'] }));
    const child = f.service.createBudget(f.owner,budget({ name:'子标签',rule:'tag',tags:['饮食'],parentId:parent.id }));
    const entry = f.service.createEntry(f.owner,transaction({ category:'交通',tags:['饮食'] })); assert.deepEqual(entry.budgetIds,[]);
    assert.equal(f.service.list(f.owner,filter({ budgetId:child.id })).total,0);
  });
  it('手动专项按选择计入；绑定手动子预算也归手动上级', t => {
    const f = setup(t); const root = f.service.createBudget(f.owner,budget({ rule:'manual' })); const child = f.service.createBudget(f.owner,budget({ name:'酒店',rule:'manual',parentId:root.id }));
    f.service.createEntry(f.owner,transaction());
    const entry = f.service.createEntry(f.owner,transaction({ manualBudgetIds:[child.id,child.id] }));
    assert.deepEqual(new Set(entry.budgetIds),new Set([root.id,child.id])); assert.equal(f.service.budgets(f.owner)[0]?.spentMinor,1850);
    assert.throws(() => f.service.createEntry(f.owner,transaction({ manualBudgetIds:[child.id],occurredAt:'2030-02-01T00:00:00Z' })),apiError('VALIDATION_FAILED'));
    assert.throws(() => f.service.createEntry(f.owner,transaction({ type:'income',category:'生活费',manualBudgetIds:[child.id] })),apiError('VALIDATION_FAILED'));
  });
  it('自动预算不能强制手动绑定；不存在/他人预算与账户均被拒绝', t => {
    const f = setup(t); const auto = f.service.createBudget(f.owner,budget()); const foreign = f.service.createBudget(f.other,budget({ rule:'manual' }));
    assert.throws(() => f.service.createEntry(f.owner,transaction({ manualBudgetIds:[auto.id] })),apiError('VALIDATION_FAILED'));
    assert.throws(() => f.service.createEntry(f.owner,transaction({ manualBudgetIds:[foreign.id] })),apiError('NOT_FOUND'));
    const otherEntry = f.service.createEntry(f.other,transaction());
    assert.throws(() => f.service.createEntry(f.owner,transaction({ accountId:otherEntry.accountId })),apiError('NOT_FOUND'));
    assert.throws(() => f.service.getEntry(f.owner,otherEntry.id),apiError('NOT_FOUND'));
  });
  it('超额、预警、未开始和已结束状态；额度不阻止真实记账', t => {
    const f = setup(t); f.clock.now = Date.parse('2030-01-15T00:00:00Z'); const b = f.service.createBudget(f.owner,budget({ amountMinor:2000 }));
    f.service.createEntry(f.owner,transaction({ amountMinor:1600 })); assert.equal(f.service.budgets(f.owner)[0]?.status,'warning');
    f.service.createEntry(f.owner,transaction({ amountMinor:500 })); const over = f.service.budgets(f.owner)[0]; assert.equal(over?.status,'exceeded'); assert.equal(over?.remainingMinor,-100); assert.equal(over?.usedPercent,105);
    f.service.updateBudget(f.owner,b.id,{ ...budget({ amountMinor:5000 }),expectedVersion:b.version }); f.clock.now=Date.parse('2030-02-01'); assert.equal(f.service.budgets(f.owner)[0]?.status,'ended');
    f.clock.now=Date.parse('2029-12-01'); assert.equal(f.service.budgets(f.owner)[0]?.status,'not_started');
  });
  it('循环、父子日期/范围、无条件标签、错误类别等非法预算拒绝', t => {
    const f = setup(t); const root = f.service.createBudget(f.owner,budget()); const child = f.service.createBudget(f.owner,budget({ parentId:root.id }));
    assert.throws(() => f.service.updateBudget(f.owner,root.id,{ ...budget({ parentId:child.id }),expectedVersion:root.version }),apiError('VALIDATION_FAILED'));
    assert.throws(() => f.service.createBudget(f.owner,budget({ parentId:root.id,endDate:'2030-02-01' })),apiError('VALIDATION_FAILED'));
    assert.throws(() => f.service.createBudget(f.owner,budget({ parentId:root.id,scope:'all' })),apiError('VALIDATION_FAILED'));
    assert.throws(() => f.service.createBudget(f.owner,budget({ rule:'tag',tags:[] })),apiError('VALIDATION_FAILED'));
    assert.throws(() => f.service.createBudget(f.owner,budget({ rule:'category',categories:['生活费'] })),apiError('VALIDATION_FAILED'));
    assert.throws(() => f.service.deleteBudget(f.owner,root.id,root.version),apiError('VALIDATION_FAILED'));
    assert.throws(() => f.service.updateBudget(f.owner,root.id,{ ...budget({ endDate:'2030-01-20' }),expectedVersion:root.version }),apiError('VALIDATION_FAILED'));
  });
  it('限制8层；移动有深层子项的预算也验证整棵子树', t => {
    const f = setup(t); const chain = [f.service.createBudget(f.owner,budget())];
    for (let i=1;i<8;i++) chain.push(f.service.createBudget(f.owner,budget({ parentId:chain.at(-1)!.id })));
    assert.throws(() => f.service.createBudget(f.owner,budget({ parentId:chain.at(-1)!.id })),apiError('VALIDATION_FAILED'));
    const independent = f.service.createBudget(f.owner,budget());
    assert.throws(() => f.service.updateBudget(f.owner,chain[0]!.id,{ ...budget({ parentId:independent.id }),expectedVersion:chain[0]!.version }),apiError('VALIDATION_FAILED'));
  });
  it('删除专项预算只解除绑定，不删流水，并增加流水版本', t => {
    const f = setup(t); const b = f.service.createBudget(f.owner,budget({ rule:'manual' })); const entry=f.service.createEntry(f.owner,transaction({ manualBudgetIds:[b.id] }));
    f.service.deleteBudget(f.owner,b.id,b.version); const current=f.service.getEntry(f.owner,entry.id); assert.deepEqual(current.manualBudgetIds,[]); assert.equal(current.version,2); assert.equal(f.service.summary(f.owner,filter()).expenseMinor,1850);
  });
});

describe('Ledger 店铺、筛选、幂等和并发保护', () => {
  it('店铺经营与个人分开，不双记；全部视图收入/支出正确', t => {
    const f=setup(t); const shop=f.service.createShop(f.owner,{ name:'测试手作摊' }); const personal=f.service.createBudget(f.owner,budget());
    const operating=f.service.createBudget(f.owner,budget({ name:'进货预算',scope:'shop',shopId:shop.id }));
    f.service.createEntry(f.owner,transaction()); f.service.createEntry(f.owner,transaction({ shopId:shop.id,category:'进货采购',amountMinor:3000 }));
    f.service.createEntry(f.owner,transaction({ shopId:shop.id,type:'income',category:'商品销售',amountMinor:5000 }));
    const result=f.service.shops(f.owner,'2030-01-01','2030-01-31')[0]; assert.equal(result?.profitMinor,2000); assert.equal(result?.entryCount,2);
    assert.equal(f.service.budgets(f.owner).find(b=>b.id===personal.id)?.spentMinor,1850); assert.equal(f.service.budgets(f.owner).find(b=>b.id===operating.id)?.spentMinor,3000);
    const all=f.service.summary(f.owner,filter()); assert.equal(all.count,3); assert.equal(all.netMinor,150); assert.equal(f.service.summary(f.owner,filter({scope:'personal'})).count,1);
  });
  it('其他人的店铺不能访问/绑定；店铺类别须匹配收支方向', t => {
    const f=setup(t); const foreign=f.service.createShop(f.other,{name:'他人店铺'}); const shop=f.service.createShop(f.owner,{name:'本人店铺'});
    assert.throws(()=>f.service.createEntry(f.owner,transaction({ shopId:foreign.id,category:'进货采购' })),apiError('NOT_FOUND'));
    assert.throws(()=>f.service.createEntry(f.owner,transaction({ shopId:shop.id,category:'餐饮' })),apiError('VALIDATION_FAILED'));
    assert.throws(()=>f.service.summary(f.owner,filter({scope:'shop',shopId:foreign.id})),apiError('NOT_FOUND'));
  });
  it('归档禁止新增但保留历史；有流水店铺只能归档，空店铺可删除', t => {
    const f=setup(t); const shop=f.service.createShop(f.owner,{name:'本人店铺'}); f.service.createEntry(f.owner,transaction({ shopId:shop.id,category:'进货采购' }));
    assert.throws(()=>f.service.deleteShop(f.owner,shop.id,shop.version),apiError('VALIDATION_FAILED'));
    const archived=f.service.updateShop(f.owner,shop.id,{name:shop.name,archived:true,expectedVersion:shop.version}); assert.equal(archived.expenseMinor,1850);
    assert.throws(()=>f.service.createEntry(f.owner,transaction({shopId:shop.id,category:'进货采购'})),apiError('VALIDATION_FAILED'));
    const empty=f.service.createShop(f.owner,{name:'空店铺'}); assert.equal(f.service.deleteShop(f.owner,empty.id,empty.version).deleted,true);
  });
  it('日期、类别、标签、搜索与分页；列表/每日/类别金额一致，标签不重复记账', t => {
    const f=setup(t); f.service.createEntry(f.owner,transaction({note:'食堂早餐',tags:['饮食','日常']})); f.service.createEntry(f.owner,transaction({ category:'学习',amountMinor:6000,tags:['日常'] }));
    f.service.createEntry(f.owner,transaction({ type:'income',category:'生活费',amountMinor:10000 }));
    const subset=filter({ tag:'饮食',search:'早餐',type:'expense',category:'餐饮' }); const totals=f.service.summary(f.owner,subset); assert.equal(totals.expenseMinor,1850); assert.equal(f.service.list(f.owner,subset).total,1);
    const all=f.service.summary(f.owner,filter()); assert.equal(all.expenseMinor,7850); assert.equal(all.daily.reduce((sum,d)=>sum+d.expenseMinor,0),7850); assert.equal(all.categories.filter(c=>c.type==='expense').reduce((sum,c)=>sum+c.amountMinor,0),7850); assert.equal(all.daily.length,31);
    const page1=f.service.list(f.owner,filter({page:1,limit:2})); const page2=f.service.list(f.owner,filter({page:2,limit:2})); assert.equal(page1.hasMore,true); assert.equal(page2.hasMore,false); assert.equal(new Set([...page1.items,...page2.items].map(v=>v.id)).size,3);
  });
  it('同键同内容仅一笔、异内容冲突、同键按用户隔离；失败事务不留痕', t => {
    const f=setup(t); const key='ledger_test_idempotent'; const create=()=>f.service.write(f.owner,key,'POST:transactions',transaction(),()=>f.service.createEntry(f.owner,transaction()));
    const created = create(); assert.equal(created.id,create().id); assert.equal(f.service.list(f.owner,filter()).total,1);
    assert.equal(f.service.write(f.owner,key,'POST:transactions',Object.fromEntries(Object.entries(transaction()).reverse()),()=>f.service.createEntry(f.owner,transaction())).id,created.id);
    assert.throws(()=>f.service.write(f.owner,key,'POST:transactions',transaction({amountMinor:900}),()=>null),apiError('IDEMPOTENCY_CONFLICT'));
    f.service.write(f.other,key,'POST:transactions',transaction(),()=>f.service.createEntry(f.other,transaction())); assert.equal(f.service.list(f.other,filter()).total,1);
    assert.throws(()=>f.service.write(f.owner,'ledger_rollback_key','POST:transactions',{},()=>{ f.service.createEntry(f.owner,transaction()); throw new Error('simulate failure'); }));
    assert.equal(f.service.list(f.owner,filter()).total,1); assert.equal(f.db.prepare('SELECT key FROM ledger_idempotency WHERE key=?').get('ledger_rollback_key'),undefined);
  });
  it('过期版本与跨用户的编辑/删除拒绝，不破坏汇总', t => {
    const f=setup(t); const entry=f.service.createEntry(f.owner,transaction()); f.service.updateEntry(f.owner,entry.id,{...transaction({amountMinor:500}),expectedVersion:1});
    assert.throws(()=>f.service.updateEntry(f.owner,entry.id,{...transaction(),expectedVersion:1}),apiError('VERSION_CONFLICT'));
    assert.throws(()=>f.service.deleteEntry(f.owner,entry.id,1),apiError('VERSION_CONFLICT'));
    assert.throws(()=>f.service.deleteEntry(f.other,entry.id,2),apiError('NOT_FOUND')); assert.equal(f.service.summary(f.owner,filter()).expenseMinor,500);
  });
});
