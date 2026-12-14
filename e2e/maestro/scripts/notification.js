const response = http.post('http://127.0.0.1:7777/notification', {
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ appId: APP_ID, text: TEXT }),
})
if (response.status !== 200) throw new Error(`notification failed: ${response.status} ${response.body}`)
