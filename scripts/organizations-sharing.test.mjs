import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readOrganizationJoinInput, organizationJoinLink } from '../apps/web/src/features/organizations/sharing.ts';
const code='7d9cc841f36b4a2ea8093acdb7f51462';

test('组织加入分享：准确保留加入码，模式隔离，链接只在本地解析',()=>{
  const live=organizationJoinLink('https://campus.example',code,'live'),preview=organizationJoinLink('https://campus.example',code,'demo');
  assert.equal(new URL(live).pathname,'/app/organizations');
  assert.equal(new URL(live).searchParams.get('join'),code);
  assert.equal(new URL(live).searchParams.get('demo'),'0');
  assert.equal(new URL(preview).searchParams.get('demo'),'1');
  assert.equal(readOrganizationJoinInput('  '+code+'  '),code);
  assert.equal(readOrganizationJoinInput(live),code);
  assert.equal(readOrganizationJoinInput(preview),code);
  assert.equal(readOrganizationJoinInput('/app/organizations?join='+code),code);
  assert.throws(()=>readOrganizationJoinInput(''),/填写/);
  assert.throws(()=>readOrganizationJoinInput('application_id'),/编号不能代替/);
  assert.throws(()=>readOrganizationJoinInput('https://campus.example/app/organizations?organization=org123'),/格式无效/);
  assert.throws(()=>readOrganizationJoinInput('https://name:secret@campus.example/app/organizations?join='+code),/加入链接/);
  assert.throws(()=>readOrganizationJoinInput('https://campus.example/unrelated?join='+code),/加入链接/);
  assert.throws(()=>readOrganizationJoinInput('javascript:alert(1)'),/格式无效/);
});
