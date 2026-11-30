const response = http.post('http://127.0.0.1:7777/face-id', { body: '{}' })
if (response.status !== 200) throw new Error(`face-id failed: ${response.status} ${response.body}`)
