import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createOrganizationDemoClient, ORGANIZATION_DEMO_CODE } from '../apps/web/src/features/organizations/demo.ts';
const key=()=>({'Idempotency-Key':'demotest_'+crypto.randomUUID()});
test('组织设计演示：数据只在内存中，读取/创建/申请/活动/任务不访问真实 API',async()=>{
  const original=globalThis.fetch;let network=0;globalThis.fetch=()=>{network++;throw new Error('Demo must never fetch');};
  const client=createOrganizationDemoClient('demo_test_actor','示例同学');
  try{
    const index=await client.request('/api/v1/organizations');assert.equal(index.items.length,4);assert.ok(index.items.every(org=>org.logoKind==='symbol'&&org.coverMediaId&&org.galleryMediaIds.length===3));
    const org=index.items[0],body={name:'示例新组织',type:'organization',logoKind:'symbol',logoSymbol:'heart',color:'#899b38',joinMode:'approval'},headers=key();const one=await client.request('/api/v1/organizations',{method:'POST',body,headers}),two=await client.request('/api/v1/organizations',{method:'POST',body,headers});assert.equal(one.id,two.id);
    const patched=await client.request('/api/v1/organizations/'+one.id,{method:'PATCH',body:{expectedVersion:one.version,tagline:'调整只影响当前预览'},headers:key()});assert.equal(patched.tagline,'调整只影响当前预览');assert.equal(patched.logoSymbol,'heart');
    const received=await client.request('/api/v1/invitations');assert.equal(received.items.length,2);
    const applied=await client.request('/api/v1/organization-applications',{method:'POST',body:{code:ORGANIZATION_DEMO_CODE,message:'喜欢阅读和分享'},headers:key()});assert.equal(applied.state,'pending');
    const applications=await client.request('/api/v1/organization-applications?organizationId='+org.id);assert.equal(applications.items.length,2);const reviewPath=`/api/v1/organizations/${org.id}/applications/${applications.items[0].id}/review`,reviewBody={expectedVersion:1,decision:'accept',note:'欢迎'},reviewHeaders=key(),approved=await client.request(reviewPath,{method:'POST',body:reviewBody,headers:reviewHeaders});assert.equal(approved.state,'accepted');assert.equal((await client.request(`/api/v1/organizations/${org.id}/members`)).items.length,7);
    const tasks=await client.request('/api/v1/tasks?organizationId='+org.id),own=tasks.items.find(task=>task.assigneeId==='demo_test_actor');await client.request(`/api/v1/tasks/${own.id}/complete`,{method:'POST',body:{expectedVersion:own.version},headers:key()});assert.equal((await client.request('/api/v1/tasks/'+own.id)).status,'done');
    assert.equal((await client.image(org.coverMediaId)).type,'image/svg+xml');assert.equal(network,0);
    const manager=(await client.request(`/api/v1/organizations/${org.id}/members`)).items.find(member=>member.role==='manager');await client.request(`/api/v1/organizations/${org.id}/transfer-ownership`,{method:'POST',body:{expectedVersion:org.version,newOwnerMembershipId:manager.id},headers:key()});await assert.rejects(()=>client.request(reviewPath,{method:'POST',body:reviewBody,headers:reviewHeaders}),error=>error.code==='FORBIDDEN');for(const decision of ['accept','decline'])await assert.rejects(()=>client.request(`/api/v1/organizations/${org.id}/applications/${applications.items[1].id}/review`,{method:'POST',body:{expectedVersion:1,decision},headers:key()}),error=>error.code==='FORBIDDEN');assert.equal(network,0);
    const fresh=createOrganizationDemoClient('demo_test_actor','示例同学');assert.equal((await fresh.request('/api/v1/organizations')).items.length,4);fresh.dispose();
  }finally{client.dispose();globalThis.fetch=original;}
});
