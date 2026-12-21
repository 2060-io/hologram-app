const response = http.post('http://127.0.0.1:7777/install', {
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ build: BUILD }),
})
if (response.status !== 200) throw new Error(`install failed: ${response.status} ${response.body}`)
console.log(response.body)
