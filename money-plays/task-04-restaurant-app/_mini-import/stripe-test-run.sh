#!/bin/zsh
# Stripe TEST-mode end-to-end check for the TASK-04 restaurant app. Run by Nathan in his own terminal.
# - Asks for a Stripe TEST secret key (sk_test_...) without echoing it. It lives only in this shell's memory:
#   not written to any file, not logged, not in shell history.
# - Starts the app on 127.0.0.1:8096 with a throwaway data file, places one test order, prints the Stripe Checkout URL.
# - Pay on that page with Stripe's test card 4242 4242 4242 4242, any future date, any CVC. No real money moves.
# - Press Enter here when done; the server stops and the throwaway data is deleted.
set -u
cd "$(dirname "$0")"
print -n "Stripe TEST secret key (sk_test_..., hidden): "; read -rs KEY; print
[[ "$KEY" == sk_test_* ]] || { print "Not a test key. Stopping. Live keys are never used here."; unset KEY; exit 1; }
DATA="$(mktemp -t t04stripe).json"
STRIPE_SECRET_KEY="$KEY" PORT=8096 DATA_FILE="$DATA" node server.mjs & PID=$!
unset KEY
trap 'kill $PID 2>/dev/null; rm -f "$DATA"' EXIT
sleep 1.5
RESP=$(curl -fsS -X POST http://127.0.0.1:8096/api/orders -H 'content-type: application/json' \
  -d '{"name":"Test Customer","items":[{"id":"app-1","qty":2},{"id":"app-2","qty":1}]}') || { print "Order request failed (see server output above)."; exit 1; }
print "$RESP" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);console.log("order:",j.order.id,"total cents:",j.order.totalCents,"payment:",j.order.payment);console.log("CHECKOUT URL:",j.checkoutUrl||"(none: Stripe not active)")})'
print "Open the URL, pay with 4242 4242 4242 4242. Then press Enter to stop the server."
read -r _
