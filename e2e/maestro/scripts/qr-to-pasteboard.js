const response = http.post('http://127.0.0.1:7777/qr-to-pasteboard', {
  headers: { 'Content-Type': 'application/json' },
  body: '{}',
})
if (response.status !== 200) throw new Error(`qr-to-pasteboard failed: ${response.status} ${response.body}`)
