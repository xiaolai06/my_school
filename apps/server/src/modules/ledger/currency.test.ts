import assert from 'node:assert/strict';
import { describe,it } from 'node:test';
import { ledgerConvertToCny,ledgerConvertFromCny,ledgerRateScaled,ledgerEntryInputSchema,ledgerFilterSchema,parseLedgerMoney } from '@orulink/shared';
import { authFixture,apiError } from '../../test-support/auth.js';
import { migrateLedgerCurrency } from '../../db/ledger-migration.js';
import { LedgerService } from './service.js';
const entry=(values:Record<string,unknown>={})=>({type:'expense',category:'餐饮',amountMinor:1000,occurredAt:'2030-01-10T04:00:00Z',...values});
const range=(values:Record<string,unknown>={})=>ledgerFilterSchema.parse({startDate:'2030-01-01',endDate:'2030-01-31',...values});

describe('Ledger 多币种与无损迁移',()=>{
  it('美元、日元按各自最小单位精确换算，使用整数四舍五入',()=>{
    assert.equal(ledgerConvertToCny(1999,'USD','7.2'),14393);
    assert.equal(ledgerConvertToCny(500,'JPY','0.05'),2500);
    assert.equal(ledgerConvertToCny(1,'JPY','0.005'),1);
    assert.equal(ledgerConvertToCny(1,'USD','0.5'),1);
    assert.equal(ledgerConvertFromCny(14393,'USD','7.2'),1999);
    assert.equal(ledgerConvertFromCny(-14393,'USD','7.2'),-1999);
    assert.equal(ledgerConvertFromCny(2500,'JPY','0.05'),500);
    assert.equal(parseLedgerMoney('500','JPY'),500);assert.equal(parseLedgerMoney('500.01','JPY'),null);
  });
  it('外币缺失/非法汇率拒绝，不能伪造折算额或人民币汇率',()=>{
    for(const value of ['', '0','-1','Infinity','7.1234567','1e2'])assert.equal(ledgerRateScaled(value),null,value);
    for(const exchangeRate of [null,'0','-1','7.1234567'])assert.equal(ledgerEntryInputSchema.safeParse(entry({currency:'USD',exchangeRate})).success,false);
    assert.equal(ledgerEntryInputSchema.safeParse(entry({currency:'CNY',exchangeRate:'7.2'})).success,false);
    assert.equal(ledgerEntryInputSchema.safeParse({...entry({currency:'USD',exchangeRate:'7.2'}),baseAmountMinor:1}).success,false);
    assert.equal(ledgerEntryInputSchema.safeParse(entry({currency:'JPY',exchangeRate:'0.000001',amountMinor:1})).success,false,'折算不足1分不允许伪装成0支出');
    assert.equal(ledgerEntryInputSchema.safeParse(entry({currency:'USD',exchangeRate:'7.2',amountMinor:100000000})).success,false);
  });
  it('混币汇总/每日/类别/预算/账户全部使用已记录的人民币折算额',t=>{
    const f=authFixture(t);const owner=f.seedUser().id;const service=new LedgerService(f.database,f.now);
    const budget=service.createBudget(owner,{name:'统一预算',amountMinor:20000,rule:'all',startDate:'2030-01-01',endDate:'2030-01-31'});
    service.createEntry(owner,entry({currency:'USD',exchangeRate:'7.2'}));service.createEntry(owner,entry({currency:'JPY',exchangeRate:'0.05',amountMinor:500}));service.createEntry(owner,entry({amountMinor:1850}));service.createEntry(owner,entry({type:'income',category:'生活费',currency:'USD',exchangeRate:'7.2',amountMinor:2000}));
    const summary=service.summary(owner,range());assert.equal(summary.expenseMinor,11550);assert.equal(summary.incomeMinor,14400);assert.equal(summary.netMinor,2850);
    assert.equal(summary.daily.reduce((sum,d)=>sum+d.expenseMinor,0),11550);assert.equal(summary.categories.find(g=>g.category==='餐饮')?.amountMinor,11550);
    assert.equal(service.budgets(owner).find(b=>b.id===budget.id)?.spentMinor,11550);assert.equal(service.accounts(owner)[0]?.balanceMinor,2850);
    assert.equal(service.summary(owner,range({currency:'USD'})).expenseMinor,7200);assert.equal(service.list(owner,range({currency:'JPY'})).items[0]?.amountMinor,500);
  });
  it('修改原币/汇率和删除后重算；参考显示不改变历史金额',t=>{
    const f=authFixture(t);const owner=f.seedUser().id;const service=new LedgerService(f.database,f.now);const created=service.createEntry(owner,entry({currency:'USD',exchangeRate:'7.2'}));
    assert.equal(created.amountMinor,1000);assert.equal(created.baseAmountMinor,7200);
    const reference=ledgerConvertFromCny(created.baseAmountMinor,'EUR','8.8');assert.equal(reference,818);assert.equal(service.getEntry(owner,created.id).baseAmountMinor,7200);
    const changed=service.updateEntry(owner,created.id,{...entry({currency:'USD',exchangeRate:'7.5'}),expectedVersion:1});assert.equal(changed.baseAmountMinor,7500);assert.equal(service.summary(owner,range()).expenseMinor,7500);
    service.deleteEntry(owner,changed.id,changed.version);assert.equal(service.summary(owner,range()).expenseMinor,0);
  });
  it('旧客户端不能省略币种而意外把外币记录改为人民币',t=>{
    const f=authFixture(t);const owner=f.seedUser().id;const service=new LedgerService(f.database,f.now);const created=service.createEntry(owner,entry({currency:'USD',exchangeRate:'7.2'}));
    assert.throws(()=>service.updateEntry(owner,created.id,{...entry(),expectedVersion:1}),apiError('VALIDATION_FAILED'));assert.equal(service.getEntry(owner,created.id).currency,'USD');
  });
  it('店铺外币收入与成本同样按历史折算，不重复计入个人预算',t=>{
    const f=authFixture(t);const owner=f.seedUser().id;const service=new LedgerService(f.database,f.now);const shop=service.createShop(owner,{name:'跨币小店'});
    service.createEntry(owner,entry({shopId:shop.id,type:'income',category:'商品销售',currency:'USD',exchangeRate:'7.2',amountMinor:2000}));service.createEntry(owner,entry({shopId:shop.id,category:'进货采购',currency:'JPY',exchangeRate:'0.05',amountMinor:500}));
    assert.equal(service.shops(owner,'2030-01-01','2030-01-31')[0]?.profitMinor,11900);assert.equal(service.summary(owner,range({scope:'personal'})).count,0);
  });
  it('旧CNY表追加列并原样保留金额、日期、版本，迁移可重复执行',t=>{
    const f=authFixture(t);const owner=f.seedUser().id;const service=new LedgerService(f.database,f.now);const created=service.createEntry(owner,entry({amountMinor:1850,note:'原有记录'}));
    f.db.exec('ALTER TABLE ledger_transactions DROP COLUMN base_amount_minor; ALTER TABLE ledger_transactions DROP COLUMN exchange_rate; ALTER TABLE ledger_transactions DROP COLUMN currency;');
    migrateLedgerCurrency(f.db);migrateLedgerCurrency(f.db);const migrated=service.getEntry(owner,created.id);assert.equal(migrated.amountMinor,1850);assert.equal(migrated.baseAmountMinor,1850);assert.equal(migrated.currency,'CNY');assert.equal(migrated.exchangeRate,null);assert.equal(migrated.version,created.version);assert.equal(migrated.occurredAt,created.occurredAt);assert.equal(migrated.note,'原有记录');
  });
  it('旧CNY幂等响应也补齐新字段，重放不重新记账',t=>{
    const f=authFixture(t);const owner=f.seedUser().id;const service=new LedgerService(f.database,f.now);const key='ledger_legacy_currency_replay';const input=entry({amountMinor:1850});const result=service.write(owner,key,'POST:transactions',input,()=>service.createEntry(owner,input));
    const {baseAmountMinor:_base,exchangeRate:_rate,...legacy}=result;f.database.execute('UPDATE ledger_idempotency SET response=? WHERE owner_id=? AND key=?',JSON.stringify(legacy),owner,key);
    const replay=service.write(owner,key,'POST:transactions',input,()=>service.createEntry(owner,input));assert.equal(replay.id,result.id);assert.equal(replay.baseAmountMinor,1850);assert.equal(replay.exchangeRate,null);assert.equal(service.list(owner,range()).total,1);
  });
});
