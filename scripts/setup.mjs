import {readFileSync,writeFileSync} from 'node:fs'
import {randomBytes} from 'node:crypto'
const env=readFileSync('.env.example','utf8').replaceAll('GENERATE_SECRET',()=>randomBytes(20).toString('hex'))
try{
  writeFileSync('.env',env,{flag:'wx',mode:0o600})
  console.log('已生成 .env，请查看 ADMIN_PASSWORD，并按需填写 AI 密钥。')
}catch(e){
  if(e.code!=='EEXIST') throw e
  console.log('保留已有 .env。')
}
