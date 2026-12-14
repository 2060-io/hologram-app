const response = http.post('http://127.0.0.1:7777/put', {
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ key: KEY, value: VALUE }),
})
if (response.status !== 200) throw new Error(`put failed: ${response.status} ${response.body}`)
