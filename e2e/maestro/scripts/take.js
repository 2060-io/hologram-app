const response = http.post('http://127.0.0.1:7777/take', {
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ key: KEY }),
})
if (response.status !== 200) throw new Error(`take failed: ${response.status} ${response.body}`)
output.taken = response.body
