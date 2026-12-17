from pathlib import Path
import hashlib, json
ROOT=Path(__file__).resolve().parent
PART=ROOT/'import-web'
license=(PART/'vendor/LICENSE').read_text()
crypto_licenses='\nIncluded crypto libraries (bundled locally; no network fetch at runtime):\n'
for name in ('@noble/hashes','@noble/ciphers'):
    path=PART/'node_modules'/name/'LICENSE'
    crypto_licenses+=name+' license:\n'+path.read_text()+'\n'
header='/*\nWorkBuddy local JSON file importer / Surge iOS 6\nGenerated from import-web/{core,handler,client}.js and index.html.\nNever add credentials to this file. Runtime libraries are bundled locally; no external fetch.\nTweetNaCl.js 1.0.3 and WorkDaddy decoder license notices follow.\n'+license.replace('*/','* /')+crypto_licenses.replace('*/','* /')+'\n*/\n'
nacl=(PART/'vendor/nacl-fast.min.js').read_text()
assets={
 'WB_IMPORT_HTML':(PART/'index.html').read_text(),
 'WB_IMPORT_CLIENT':(PART/'client.js').read_text(),
 'WB_IMPORT_NACL':nacl,
 'WB_IMPORT_WORKDADDY':(PART/'workdaddy.bundle.js').read_text(),
 'WB_IMPORT_WORKDADDY_WORKER':(PART/'workdaddy-worker.js').read_text(),
}
out=header+"'use strict';\nvar self = typeof globalThis !== 'undefined' ? globalThis : this;\n"
out+=nacl+'\nvar nacl = self.nacl;\n'
for name,value in assets.items():
    out+='const '+name+' = '+json.dumps(value,ensure_ascii=False)+';\n'
out+=(PART/'core.js').read_text()+'\n'+(PART/'handler.js').read_text()
(ROOT/'wb_json_file_import.js').write_text(out)
print('Built wb_json_file_import.js:',len(out.encode()),'bytes; SHA256',hashlib.sha256(out.encode()).hexdigest())
