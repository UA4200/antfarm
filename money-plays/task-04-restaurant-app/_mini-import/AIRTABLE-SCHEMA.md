# Airtable base for the restaurant app

Create one base with these three tables. Field names must match exactly (case and spaces). The app uses `typecast: true`, so single-select options are created automatically.

Token: a personal access token scoped to **this base only**, with `data.records:read` and `data.records:write`. Store it as `AIRTABLE_TOKEN`. The base id (`app…`) goes in `AIRTABLE_BASE_ID`.

## Orders
| Field | Type |
|---|---|
| Order ID | Single line text (primary) |
| Status | Single select: pending, paid |
| Name | Single line text |
| Phone | Phone number |
| Items JSON | Long text |
| Subtotal Cents | Number (integer) |
| Discount Cents | Number (integer) |
| Tax Cents | Number (integer) |
| Total Cents | Number (integer) |
| Payment | Single select: pay-at-pickup, stripe |
| Stripe Session | Single line text |
| Created At | Single line text (ISO time) |
| Paid At | Single line text (ISO time) |
| Points Awarded | Number (integer) |

## Bookings
| Field | Type |
|---|---|
| Booking ID | Single line text (primary) |
| Date | Single line text (YYYY-MM-DD) |
| Time | Single line text (HH:MM) |
| Party | Number (integer) |
| Name | Single line text |
| Phone | Phone number |
| Notes | Long text |
| Status | Single select: confirmed, cancelled |
| Created At | Single line text (ISO time) |

## Customers
| Field | Type |
|---|---|
| Phone | Phone number (primary, E.164 like +15550100242) |
| Name | Single line text |
| Points | Number (integer) |

Staff views to add: "Today's pickups" (Orders, Status = pending, sorted by Created At) and "Tonight's bookings" (Bookings, Date = today).
