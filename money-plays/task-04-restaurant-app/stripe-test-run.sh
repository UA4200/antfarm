#!/bin/bash
# Stripe TEST-mode end-to-end check for the TASK-04 restaurant app. Nathan runs this in his own Terminal on the mini.
# - Asks for a Stripe TEST secret key (sk_test_... or rk_test_...) without echoing it. The key lives only in this
#   shell's memory: never written to a file, never logged, never in shell history.
# - Starts the app on 127.0.0.1:8096 with a throwaway data file and opens a real Stripe test Checkout.
# - Pay with Stripe's test card 4242 4242 4242 4242, any future date, any CVC. No real money moves.
# - Press Enter here when done; the server stops and the throwaway data is deleted.
set -u
cd "$(dirname "$0")"
printf "Stripe TEST secret key (sk_test_... or rk_test_..., hidden): "; read -rs KEY; echo
case "$KEY" in sk_test_*|rk_test_*) ;; *) echo "Not a test key. Stopping. Live keys are never used here."; unset KEY; exit 1;; esac
DATA="$(mktemp -t t04stripe.XXXXXX)"; rm -f "$DATA"; DATA="$DATA.json"
PAYMENTS=stripe STRIPE_SECRET_KEY="$KEY" PORT=8096 DATA_FILE="$DATA" PUBLIC_BASE_URL=http://127.0.0.1:8096 node server.mjs & PID=$!
unset KEY
trap 'kill $PID 2>/dev/null; rm -f "$DATA" "$DATA.tmp"' EXIT
sleep 1.5
RESP=$(curl -fsS -X POST http://127.0.0.1:8096/api/orders -H 'content-type: application/json' \
  -d '{"lines":[{"id":"m-burger","qty":1},{"id":"s-wings","qty":1}],"customer":{"name":"Test Customer","phone":"5550100199"}}') \
  || { echo "Order request failed (see server output above)."; exit 1; }
URL=$(printf '%s' "$RESP" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);console.error("order:",j.orderId,"total cents:",j.totalCents,"payments:",j.paymentsMode);console.log(j.checkoutUrl||"")})')
[ -n "$URL" ] || { echo "No checkout URL: Stripe mode did not start."; exit 1; }
echo "CHECKOUT URL: $URL"
command -v open >/dev/null && open "$URL"
echo "Pay with 4242 4242 4242 4242. Stripe sends you back to the app, which shows the order as paid."
echo "Then press Enter here to stop the server."
read -r _
