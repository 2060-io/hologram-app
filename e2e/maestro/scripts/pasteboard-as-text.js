const response = http.post('http://127.0.0.1:7777/pasteboard-as-text', {
  headers: { 'Content-Type': 'application/json' },
  body: '{}',
})
if (response.status !== 200) throw new Error(`pasteboard-as-text failed: ${response.status} ${response.body}`)
