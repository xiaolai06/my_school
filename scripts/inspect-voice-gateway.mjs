/** Check saved Windows settings; --synthesize additionally generates one clip. Never prints keys. */
import { DatabaseSync } from 'node:sqlite';
import { config } from '../apps/server/src/env.ts';
import { decryptKey } from '../apps/server/src/modules/assistant/provider.ts';
import { VoiceGatewayClient } from '../apps/server/src/integrations/robot/VoiceGatewayClient.ts';

const db=new DatabaseSync(config.databaseFile,{readOnly:true});
try{
  const rows=db.prepare('SELECT owner_id,dto FROM robot_voice_gateway_settings ORDER BY rowid DESC').all();
  if(!rows.length)throw new Error('No saved gateway configuration');
  for(const row of rows){
    const saved=JSON.parse(row.dto);
    if(!saved.encryptedKey)continue;
    const client=new VoiceGatewayClient(saved.origin,decryptKey(`robot-voice-gateway:${row.owner_id}`,saved.encryptedKey));
    try{
      const result=await client.inspect();
      const pcm=process.argv.includes('--synthesize')?await client.fullAudio('project-voice-check',saved.voiceId,'嗯，我在。',
        AbortSignal.timeout(60000),1,()=>{},undefined,'waiting'):undefined;
      console.log(JSON.stringify({connected:true,origin:saved.origin,selectedVoice:saved.voiceId,
        selectedVoiceAvailable:result.voices.voices.some(v=>v.voice_id===saved.voiceId&&v.available),
        ttsConnected:result.capabilities.tts.upstream_connected,delivery:result.capabilities.tts.delivery,
        duplex:result.capabilities.session.duplex,inferenceVerified:!!pcm,
        audioBytes:pcm?.length,audioDurationMs:pcm?pcm.length/48:undefined,
        voices:result.voices.voices.map(v=>({id:v.voice_id,available:v.available}))}));
    }catch(error){
      console.log(JSON.stringify({connected:false,origin:saved.origin,selectedVoice:saved.voiceId,
        error:error instanceof Error?error.message:'Gateway inspection failed'}));
      process.exitCode=1;
    }
  }
}finally{db.close();}
