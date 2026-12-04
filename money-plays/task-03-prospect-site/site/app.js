// Booking "request" mode: builds a message and hands it to the visitor's own
// WhatsApp / SMS / email app. This site never sends anything itself.
(() => {
  const form = document.getElementById("booking");
  if (!form) return;
  form.addEventListener("submit", e => {
    e.preventDefault();
    if (!form.reportValidity()) return;
    const via = e.submitter?.value || "sms";
    const f = new FormData(form);
    const lines = [
      `Hi ${form.dataset.biz}, I'd like to book: ${f.get("service")}.`,
      f.get("day") ? `Preferred day: ${f.get("day")}.` : "",
      `Name: ${f.get("name")}. Phone: ${f.get("phone")}.`,
      f.get("note") ? `Note: ${f.get("note")}` : "",
    ].filter(Boolean).join("\n");
    const body = encodeURIComponent(lines);
    let url;
    if (via === "wa" && form.dataset.wa) url = `https://wa.me/${form.dataset.wa}?text=${body}`;
    else if (via === "email" && form.dataset.email) url = `mailto:${form.dataset.email}?subject=${encodeURIComponent("Appointment request")}&body=${body}`;
    else url = `sms:${form.dataset.tel}?&body=${body}`;
    window.location.href = url;
  });
})();
