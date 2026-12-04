'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {randomBytes,createCipheriv,createDecipheriv}=require('node:crypto');
function createVault(dbFile) {
  const file=path.join(path.dirname(dbFile),'delivery.key');
  fs.mkdirSync(path.dirname(file),{recursive:true});
  try { fs.writeFileSync(file,randomBytes(32),{flag:'wx',mode:0o600}); }
  catch(e) { if(e.code!=='EEXIST') throw e; }
  const key=fs.readFileSync(file);
  if(key.length!==32) throw Error('delivery.key inválida; restaure o backup.');
  return {
    seal(text) { const iv=randomBytes(12), c=createCipheriv('aes-256-gcm',key,iv);
      const encrypted=Buffer.concat([c.update(text,'utf8'),c.final()]);
      return Buffer.concat([iv,c.getAuthTag(),encrypted]).toString('base64'); },
    open(text) { const b=Buffer.from(text,'base64'),c=createDecipheriv('aes-256-gcm',key,b.subarray(0,12));
      c.setAuthTag(b.subarray(12,28)); return Buffer.concat([c.update(b.subarray(28)),c.final()]).toString('utf8'); },
  };
}
module.exports={createVault};
