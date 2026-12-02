import test from 'node:test';
import assert from 'node:assert/strict';
import { hasLoginIdentity } from '../src/pilot-auth.js';

test('saved Baileys login identity is usable even when registered flag is false',()=>{
 assert.equal(hasLoginIdentity({creds:{registered:false,me:{id:'6281234567890:1@s.whatsapp.net'}}}),true);
 assert.equal(hasLoginIdentity({creds:{registered:true}}),false);
 assert.equal(hasLoginIdentity({creds:{me:{id:''}}}),false);
 assert.equal(hasLoginIdentity(undefined),false);
});
