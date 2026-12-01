const crypto=require('crypto');const S='local-test-secret-local-test-secret-1234';const b=o=>Buffer.from(JSON.stringify(o)).toString('base64url')
exports.sign=(p)=>{const h=b({alg:'HS256',typ:'JWT'}),q=b({iss:'supabase',exp:4102444800,...p});return `${h}.${q}.${crypto.createHmac('sha256',S).update(`${h}.${q}`).digest('base64url')}`}
if(require.main===module)console.log(exports.sign(JSON.parse(process.argv[2])))
