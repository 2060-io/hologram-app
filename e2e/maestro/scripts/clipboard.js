const response = http.post('http://127.0.0.1:7777/clipboard', { body: '{}' })
if (response.status !== 200) throw new Error(`clipboard failed: ${response.status} ${response.body}`)
const link = response.body.match(/[a-z]+:\/\/\S+/)
if (!link) throw new Error(`no link in the clipboard: ${response.body}`)
output.link = link[0]
