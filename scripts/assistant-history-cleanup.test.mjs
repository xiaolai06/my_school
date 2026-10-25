import assert from 'node:assert/strict';
import {test} from 'node:test';
import {assistantFixture} from './fixtures/assistant-runtime.mjs';

test('History cleanup spans pages, preserves ownership, busy sessions and newer conversations', async () => {
  const f=await assistantFixture();
  try {
    const {service}=f,actor=f.actors[0],other=f.actors[1];
    const old=Array.from({length:105},()=>service.createConversation(actor,{}));
    const foreign=service.createConversation(other,{});
    const internal=service.createConversation(actor,{}, {source:'record_management'});
    const busy=service.createConversation(actor,{});
    service.setConversationGuard(id=>id===busy.id);
    const cutoff=new Date().toISOString();
    const newer=service.createConversation(actor,{});
    const future=new Date(Date.parse(cutoff)+1000).toISOString();
    f.database.execute('UPDATE assistant_conversations SET dto=?,updated_at=? WHERE id=?',JSON.stringify({...newer,createdAt:future,updatedAt:future}),future,newer.id);
    const result=service.cleanupConversations(actor,{action:'trash',before:cutoff});
    assert.equal(result.changed,105);assert.equal(result.skipped,1);
    assert.ok(old.every(c=>service.conversation(actor,c.id).deletedAt));
    for(const [owner,c] of [[other,foreign],[actor,internal],[actor,busy],[actor,newer]])assert.ok(!service.conversation(owner,c.id).deletedAt);
    assert.equal(service.cleanupConversations(actor,{action:'trash',before:cutoff}).changed,0);
    const trashed=service.conversation(actor,old[0].id);
    const restored=service.trashConversation(actor,trashed.id,{expectedVersion:trashed.version},true);
    assert.ok(!restored.deletedAt);
    // Restore updates its timestamp, so use a fresh cutoff for explicit archiving.
    const archived=service.cleanupConversations(actor,{action:'archive',before:new Date().toISOString()});
    assert.equal(archived.changed,1);assert.equal(archived.skipped,1);
    assert.equal(service.conversation(actor,restored.id).archived,true);
    assert.equal(service.registry.academic.list('task',actor.userId,{view:'all'}).length,2);
    assert.throws(()=>service.cleanupConversations(actor,{action:'trash',before:new Date(Date.now()+60000).toISOString()}));
    assert.throws(()=>service.cleanupConversations(actor,{action:'trash',before:cutoff,ownerId:other.userId}));
  } finally {await f.close();}
});
