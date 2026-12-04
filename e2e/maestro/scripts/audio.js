const response = http.post(`http://127.0.0.1:7777/audio-${STEP}`, {
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ appId: APP_ID }),
})
if (response.status !== 200) throw new Error(`audio-${STEP} failed: ${response.status} ${response.body}`)
console.log(`audio-${STEP}: ${response.body}`)
