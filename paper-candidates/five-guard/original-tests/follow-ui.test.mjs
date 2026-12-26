import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
const html=readFileSync(join(process.env.PULSE_TEST_ROOT,'pulse-dashboard/index.html'),'utf8')
test('Dashboard | per-account alarm, zero and older snapshots',()=>{
 const match=html.match(/function unknownText\(a\)\{[\s\S]*?^\}/m)
 assert.ok(match,'missing dashboard presentation')
 const text=Function('money','return '+match[0])(v=>'$'+v)
 assert.equal(text({}),'')
 assert.match(text({unknown:2}),/нет данных/)
 assert.match(text({unknown:0,unknownExposure:{cash:0,pct:0,sellShares:0,alert:false}}),/0%/)
 const warn=text({unknown:1,unknownExposure:{cash:21.0001,pct:.5104545,sellShares:0,alert:true}})
 assert.match(warn,/0,51%/)
 assert.match(warn,/21\.0001/)
 assert.match(text({unknown:1,unknownExposure:{cash:0,pct:0,sellShares:2,alert:true}}),/продаж.*2/i)
 assert.match(html,/unknownWarnings\(data.accounts\)/)
 assert.match(html,/safe\(unknownText\(a\)\)/)
})
