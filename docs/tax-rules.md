# Tax rules

Every tax value Sprig uses, where it comes from, and when it was last checked. The code reads these values from `src/worker/tax/`. Rates are stored as basis points (1300 = 13%).

Note: values marked "search summary" were found through a search summary and have not been read on the official page itself. Recheck each one on the source page before launch. Marked: the Nova Scotia rate change date, the meals rule and the 2025 mileage rates.

| Rule | Value | Source | Checked |
| --- | --- | --- | --- |
| Ontario HST | 1300 bp (13%) from 2010-07-01 | https://www.canada.ca/en/revenue-agency/services/tax/businesses/topics/gst-hst-businesses/charge-collect-which-rate/calculator.html | checked 2026-12-14 |
| New Brunswick, Newfoundland and Labrador, Prince Edward Island HST | 1500 bp (15%) from 2016-10-01 | https://www.canada.ca/en/revenue-agency/services/tax/businesses/topics/gst-hst-businesses/charge-collect-which-rate/calculator.html | checked 2026-12-14 |
| Nova Scotia HST, before the change | 1500 bp (15%) from 2010-07-01 to 2025-03-31 | https://www.canada.ca/en/revenue-agency/services/tax/businesses/topics/gst-hst-businesses/charge-collect-which-rate/calculator.html | checked 2026-12-14 |
| Nova Scotia HST, after the change | 1400 bp (14%) from 2025-04-01 (search summary: change date not read on the official page) | https://www.canada.ca/en/revenue-agency/services/tax/businesses/topics/gst-hst-businesses/charge-collect-which-rate/calculator.html | checked 2026-12-14 |
| GST only (AB, BC, MB, QC, SK, NT, NU, YT) | 500 bp (5%). Sprig does not handle PST or QST. | https://www.canada.ca/en/revenue-agency/services/tax/businesses/topics/gst-hst-businesses/charge-collect-which-rate/calculator.html | checked 2026-12-14 |
| Date before a province's first rate row | No rate: `rateFor` throws `RangeError('no rate for date')`. A malformed date does the same. Sprig's GST rows start 2008-01-01, except BC (2013-04-01, after BC's HST ended). | Sprig rule, not a CRA value | checked 2026-12-14 |
| Meals and entertainment | Tax claimed back is 50% of tax paid, rounded half up to the cent (search summary: not read on the official page) | https://www.canada.ca/en/revenue-agency/services/tax/businesses/topics/gst-hst-businesses/complete-file-input-tax-credit/calculate-methods.html | checked 2026-12-14 |
| Other expense categories | Full tax paid is claimable. Not registered for GST/HST: 0. | https://www.canada.ca/en/revenue-agency/services/tax/businesses/topics/gst-hst-businesses/complete-file-input-tax-credit/calculate-methods.html | checked 2026-12-14 |
| Receipt information threshold | Receipt total of $100.00 or more (10000 cents) with tax paid needs the seller's GST/HST number. Flag: `needs_gst_number`. | https://laws-lois.justice.gc.ca/eng/regulations/sor-91-45/fulltext.html | checked 2026-12-14 |
| Mileage 2026 | 73 cents per km for the first 5,000 km, 67 cents after. NT, NU, YT: 77 and 71. | https://www.canada.ca/en/department-finance/news/2026/01/government-announces-the-2026-automobile-deduction-limits-and-expense-benefit-rates-for-businesses.html | checked 2026-12-14 |
| Mileage 2025 | 72 cents per km for the first 5,000 km, 66 cents after. NT, NU, YT: 76 and 70. (search summary: not read on the official page) | https://www.canada.ca/en/department-finance/news/2024/12/government-announces-the-2025-automobile-deduction-limits-and-expense-benefit-rates-for-businesses.html | checked 2026-12-14 |
| Mileage, any other year | The latest year in the table is used and returned as `rateYear`, so the screen can say which year's rate is shown. | Sprig rule, not a CRA value | checked 2026-12-14 |
| Rounding | Half up to the cent, on integer cents. Tax is worked out once on the document subtotal, never per line. | Sprig rule, not a CRA value | checked 2026-12-14 |
