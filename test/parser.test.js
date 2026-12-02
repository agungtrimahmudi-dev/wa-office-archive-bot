import test from 'node:test';
import assert from 'node:assert/strict';
import { parseInstruction } from '../src/parser.js';
const categories = [{id:'HK',keyword:'.HK',name:'Harian',folderId:'folder',active:true},{id:'OFF',keyword:'.OFF',name:'Off',folderId:'folder',active:false}];
test('token utuh case-insensitive, penjelasan dan raw tetap utuh', () => {
 assert.deepEqual(parseInstruction('.hk 1.1', categories), {raw:'.hk 1.1',category:categories[0],description:'1.1',reason:null});
 assert.equal(parseInstruction('.HK1', categories).reason,'UNKNOWN_CODE');
 assert.equal(parseInstruction('Lokasi pelabuhan', categories).reason,'NO_CODE');
 assert.equal(parseInstruction('.OFF', categories).reason,'DISABLED_CODE');
 assert.equal(parseInstruction('.HK', categories).description,'');
 assert.equal(parseInstruction('.HK Minggu  kedua', categories).description,'Minggu  kedua');
});
