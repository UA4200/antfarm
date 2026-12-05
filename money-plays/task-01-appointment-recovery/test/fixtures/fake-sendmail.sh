#!/bin/sh
# Test double for sendmail. Sends nothing. Appends the To: address of each message to
# $FAKE_SENDMAIL_LOG. If $FAKE_SENDMAIL_CRASH_AT is N, the Nth call kills the parent
# process (simulates a crash mid-batch, after the transport accepted nothing).
to=$(sed -n 's/^To: //p' | head -n 1 | tr -d '\r')
n=$(( $(cat "$FAKE_SENDMAIL_LOG" 2>/dev/null | wc -l) + 1 ))
if [ -n "$FAKE_SENDMAIL_CRASH_AT" ] && [ "$n" -eq "$FAKE_SENDMAIL_CRASH_AT" ]; then
  kill -9 "$PPID"
  exit 75
fi
echo "$to" >> "$FAKE_SENDMAIL_LOG"
exit 0
