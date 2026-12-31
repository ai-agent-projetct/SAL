# Portlane functional specification

Fields, lists, buttons and menus are defined in `shared/schema.js`. This page describes the rules behind them.

## Operating rules
- House status choices follow the record: HBL Generated for sea and rail, HAWB Generated for air, HLR Generated for road and courier, Nomination Generated only with a nomination number.
- Extra user rights: Approve any quote; Reopen closed jobs; Change completed or cancelled shipments. Administrators have all of them.
- BL Upload and the bill Upload attach a file. An existing House BL No is reused, otherwise a record is created. The file content is not read.
- Container Number (Operations, Configuration): filled from the container numbers on house and master shipments. States Available, In Use, Returned.
- MAWB Stock: airline, serial number and count make a range. Lock creates the numbers with a check digit. Assign MAWB on an air master takes the next free one.
- Master: Profitability opens the Shipment Profit Report for that master.
- Quote: margin %, carrier comparison (Multi Carrier Quote), modes and legs (Multimodal Shipment), customer signature, Converted To.
- Opportunity: Rate Request to vendors, vendor rates, Send for Pricing Approval, Approve Pricing.
- Pro forma: Send by Email moves To Approve to Sent, Approve moves it to Approved. It counts in the accounts from Approved on. Create Invoice gives a tax invoice number (INV/yyyy/n). Add Credit Note (RINV/yyyy/n) reverses lines and tax in proportion and settles the open amount first. Reset To Draft from Sent.
- Bill: Send by Email moves a draft to Sent, then Approve posts it and Reject makes it a draft again with the reason. Confirm still posts a draft directly. Auto-Complete copies the lines of another bill. Lines and lists show the document currency next to the company currency (USD).
- Bill: Disc.% per line, To Check with Set as Checked, permit and BOE references, terms template.
- Target: monthly target lines, value split evenly, with actuals from shipments and quotes.
- Reports: their own filters besides period and company. Shipment Analysis has rows, columns and measure, with Flip axis. Quote Analysis by Status reads the status change history. ETL reports can be kept under ETL, Download Report.
- Import: a Reference column updates that record. Such imports are listed in Bulk Update History with source Excel.

## Guided flow and proposed features
The number in brackets is the feature number in the proposal document.

### Status rules
- Each status leads only to its next steps. Skipping needs the extra right Skip status steps and a reason.
- Opportunity: Closed needs an outcome, Won or Lost, and a lost reason. An accepted quote closes its opportunity as Won.
- House and service job: Completed needs charges. Job Close needs every revenue line invoiced and every cost line billed, or the right Close with open billing and a reason. Only Reopen closed jobs undoes it.
- Pro forma: To Approve, Sent, Approved, Invoiced, Paid. Bill: Draft, Sent, Posted, Paid. A bill needs an attached file before it is posted (P32, setting billNeedsFile).
- A booking stops when the customer is over the credit limit or credit days (P31, setting creditCheck). Finance sets both.
- The name of an organization must be unique.

### Screens
- Process bar on every sales, shipment and billing record (P1). Action Centre with late items, approvals and activities (P3).
- Milestone rules give each event a due date and can block a status (P2). A master and its houses share Loaded, Departed and Arrived (P14).
- Air: HAWB and MAWB papers with an editable copy, special handling codes and a field check (P5), e-AWB messages (P6), CASS reconciliation (P7), number stock with usage (P8), weight-band rates and minimums (P9), carrier charges (P10).
- Shipments: onward shipment for transshipment (P11), re-export right (P12), share with a branch (P13), prepaid or collect per charge (P15), loading plan, stuffing report and ground rent slabs (P17), several dangerous goods lines (P18), road quote (P19), print list by mode (P20), FIATA-style bill (P21), trips and warehouse stock (P38).
- Carriers have booking, rate and tracking pages, opened from the process bar with the shipment filled in (P36).
- Tariffs: one rate for several container types, with notes (P33).
- Read Packing List and Read From Document turn a text PDF or pasted text into lines (P34). The user checks the text first.

### Accounting
- Receipts and payments with or without a job, allocation, post-dated cheques, voucher (P30). Journal entries. Inter-branch charges (P29).
- Work in progress (P24, setting wipAccounting), unrealized exchange gain (P25), cash flow (P26), view currency and account group filter (P27), operation against accounting (P28).
- GST split by place of supply, TDS, GST report (P39), Schedule III layouts (P40), e-invoice reference and code for India, Saudi Arabia, Malaysia, Philippines, Mexico and Brazil (P41, P42).

### Portals, integration, security
- Customer portal: quotes (accept or turn down), enquiry, tracking, shared documents, messages, invoices, carbon emissions (P22, P23). Vendor portal: rates and bills. A portal user sees only records of the own organization, and only files marked Shared.
- Scheduled reports as PDF, Excel or CSV (P4). API keys with an access group, API description at /api/openapi.json, signed webhooks (P37).
- Audit log, password rule and expiry, remove personal data of a person (P35).

## Assets, cheques, taxes and lists

- Asset, deferred expense and deferred revenue: straight line or declining, by month or year, with an optional first part-period. Confirm books the purchase and every line that is due; a daily task books the next ones. Set to Draft takes them out of the ledger again.
- Post-dated cheque: Registered, Deposited, Done, Bounced or Returned. The invoice stays open until the cheque is Done. Cancelling its payment marks it Bounced.
- Lock date: nothing dated on or before it can be posted, changed or cancelled. It cannot be in the future.
- Payment: internal transfer between two bank or cash journals, refund of the unallocated part, back to draft, sent mark, bank match.
- Tax: percentage, fixed amount per unit, or a group. A tax can be included in the price, be the base of the next tax, ignore earlier taxes, or be a reverse charge.
- Freight Masters (Administration) change the lists of the whole program. A switched-off entry stays readable on old records but is no longer offered.
- Volumetric weight uses the divisor of the transport mode; weights and volumes are converted with the units list.
- Master: Adjust Charges shares its revenue or cost over the houses by weight, volume, packages, TEU or equally. The last house takes the rounding difference.
- House: Assign Container splits one box from the count, Fetch Service copies vessel, voyage and dates from the next schedule of the route.
- Invoice and bill: Add Charges brings in open charges, Adjust settles against open credit, Reject returns the charges.
- Printed documents: multi-carrier (with or without tax) and multimodal quotations show one block with its own total per carrier or mode. A quotation shows percentage taxes only; the invoice calculates every kind.
- Cash rounding: a method on the invoice or bill rounds its total to a step, for example 0.05. The difference goes to account 6900. Once a document is booked its rounding stays, also when the method is changed later. A credit note takes back its share.
- A tax can have its own ledger account, and another one for credit notes. Without one, the general tax accounts are used.
- Post Automatically: a journal entry or bill posts itself on its date. If that is refused, the mark is removed and the reason is noted on the record.
- Exchange rates: a rate provider with the service ECB fetches the daily rates of the European Central Bank, by button or on a schedule when active. The bank does not publish every currency, for example not AED; those stay as they are.
- Multimodal quote: the customer accepts the whole offer or one transport mode. With one mode, only its charges stay and the shipment uses it.
- Amounts in words are printed on quotes (unless hidden), invoices and payment receipts.
- Extra rights: Manage pricing, Manage rate requests, Manage documents and Read audit log open those pages to people whose group cannot use them.
- An organization shows which others had the same tax ID when it was last saved.
- Side menu: any page can be pinned. Pins are kept in the browser.

## Imports, Word reports, groups and products

- Mapping: a scanned file can be checked first (Generate Discrepancy Log), values can be translated (Master data mapping) and missing linked records can be created. Child mappings run first on the same file. They skip names that exist and take each name once.
- ETL Operation: Revoke Data deletes the records an import created. Records that were changed or are in use are kept and listed. Imports made before this version cannot be undone. Records that an import only updated are not changed back.
- Rows that fail, in a list import or in a table such as the tariff charges, can be downloaded with an Error column.
- Docx Reports: attach a .docx to the record; the newest one is used. Write {{field}} for a value, {{customer.email}} for a field of a linked record, and {{charges.sell}} in a table row to repeat that row for every line. Fields Download lists every name. The report then appears under Print on the records of that module, for the allowed companies.
- Groups: Extra Rights are added to those of the user. Access Menus limit the side menu; this only tidies the screen, access rights are what protects records. Access rights can only narrow the access group of the user. If several groups name the same record type, what any of them allows is allowed.
- Record rules: a user sees the records that match all rules of one group, for each group with rules on that record type. The rules cover that record type only, so set one for charges or invoices as well when needed. People with record rules, or without read access to some record type, cannot open reports and dashboards, because totals would show the rest. Administrators are not limited.
- Accept quotes directly allows Direct Quote Accept, without sending the quote. Approve freight quotes does not cover service job quotes.
- Products: Create Variants makes one product for every combination of attribute values, with the extra prices added. Variants are not added by Fetch Charge Master.
- Price lists: a rule for the product comes before one for its category, then one for everything; after that the highest quantity step that is reached. They apply when a quote fetches the charge master, or with Apply Price List.
- Tax distribution: a tax can be split over several accounts by percentage, with a second split for credit notes. The percentages add up to 100; the last line takes the rounding.
- Journal entries: Reverse Entry posts the opposite entry once. Reset to Draft takes an entry out of the accounts so that it can be changed.
- A payment acquirer with Capture Amount Manually reserves a dummy card payment. The invoice stays open until Capture Payment; Void Payment releases it.

## Excel files, passwords, containers, masters and pictures

- Dashboards: Quote, Onboarding, Shipment and Carrier Booking, as tabs of the Dashboard section. The Action Centre is under Operations.
  - Cards are tables of five rows with a counter, paging, View and an Excel download. Some have a pie, doughnut or bar chart, and some let you choose 5, 10, 15 or 20 rows. A click on a part of a chart opens its records.
  - View opens exactly the records the row counts, inside the Dashboard section, with a path back. The search stays on: its chips can be taken off in the list, but the list never shows more than the row counted. The address holds the search, so Back and a reload keep it. "Export all" on the Quote Dashboard saves one row per counted quote in ten fixed columns, from Quotation Number to Destination/Delivery Country; each card's download saves the card's own table.
  - The search bar has typed searches per field, Filters (with months, quarters and years of each date), custom filters whose conditions are joined with "or", and Favorites. A favourite can open by default and can be shared with all users. Filters of one group are joined with "or", groups with "and".
  - Quote, Shipment and Carrier Booking start with Current Month. Cancelled quotes and cancelled carrier bookings are not counted, except in the Cancelled column of Top 5 Customers. Converted means the quote is Accepted and a shipment or job was made from it. Without a shipment or job, Lost is Rejected or Expired, and everything else is Pending. A quote that has a shipment but is no longer Accepted is in none of the three. The status card counts vendor rate steps as Draft or Renegotiate. Margin % is the margin divided by the cost.
  - Carrier Booking counts master shipments with a carrier. Transporters come from the carrier bookings of those master shipments.
- Archived contacts are hidden in lists until the Archived filter is on.
- Excel: the Excel button on reports and dashboards writes an .xlsx file with real numbers and dates. Text is never stored as a formula. Saved and scheduled reports can be Excel too. Lists are exported as CSV so that they can be imported again.
- Forgotten password: the sign-in page takes an email and always gives the same answer. Every administrator gets one open activity. Create Password Reset Link on the user shows a link once. It works once, for 24 hours, and a new link replaces the old one. A changed password ends all sessions of the user.
- Container numbers: new numbers on sea shipments follow ISO 6346, including the check digit. Spaces and dashes are removed. Numbers already on the shipment or in the Container Number list are accepted as they are.
- Master, Fetch From House Shipments: replaces the containers and packages with those of the houses that are not cancelled. A container shared by several houses becomes one line with the weights and volumes added. Seals entered on the master stay when the house has none. Empty voyage, route and date fields are filled from the houses.
- Sync MBL Number: on a master it copies the number to all its houses, on a house to that house only. Sea uses the MBL field, air the MAWB field.
- Pictures: company and carrier logos, flags, and pictures of users, organizations and products are uploaded as PNG, JPG or WebP, or given as a web address. The browser reduces them to 480 pixels. The company logo is printed on documents.

## Small extras

- Quote, Charges Summary: opens the report Quote Charges Summary for that quote. Charges are grouped by carrier when the quote compares carriers, and by transport mode when it has several.
- Sales & CRM lists: Quotes opens as a board with My Quotes and Open Quotes on. Empty quote columns are folded. House BL No, Service Job Number and Document Attached are looked up from the linked shipment, service job and files, so they can be searched but not sorted.
- Search on quotes, prospects, leads, opportunities and rate requests: typing searches everywhere, and the list below the box, or Enter, searches in one field.
- Quote status bar: the vendor rate and renegotiation statuses show only when the quote is in one of them. Share gives the portal address of a quote that was sent. Customer Preview opens the quotation the customer receives.
- Target vs Actual starts with Current Month, which uses the monthly target lines. Without it, each target counts over its whole period.
- Sales Agent Report: one line per quote under each agent, or Totals per agent. Quote Analysis by Status groups by quote unless another grouping is chosen.
- Operations lists: house shipments, master shipments and service jobs open as boards with empty columns folded. Cards name the customer, shipper and consignee. Lists show few columns; Choose columns adds the rest. The status order is Created, Cancelled, Completed, Job Close.
- Search in Operations: Everything, Invoices, House Shipments, Container Numbers and the MBL number also find records through their linked invoices, houses, containers and master.
- Rail shipments carry a House LR Number, use the status HLR Generated and have pickup and delivery details. Nomination Generated follows Confirmed on shipments with a nomination number.
- Carrier bookings: the booking details are on the master shipment, tab Ext. Carrier Bookings. The Carrier Bookings list holds the requests sent to carriers.
- Bill, Fetch Invoice: choose a customer invoice on a draft bill without lines. Its lines, currency and job are copied to the bill.
- E-invoice cancellation: Request EDI Cancellation needs a reason and an invoice without payments. Call Off EDI Cancellation keeps the invoice. Confirm EDI Cancellation cancels the invoice and releases its charges. Portlane does not send the cancellation to the authority; for a registered invoice it is made there first.
- Saved payment methods: a customer can keep the dummy card or dummy bank transfer for the next payment and remove it again. This needs an active payment acquirer with Allow Saving Payment Methods. No card details exist or are stored.
- Organization, Grant Portal Access (administrators only): makes the sign-in for one person, switches the portal on and shows a one-time link to choose a password. Doing it again for the same person gives a new link.
- Company, Browser Icon: shown in the browser tab while that company is chosen at the top of the page.

## Excel import, account numbers and template preview

- Excel import: every place that takes a CSV file also takes an .xlsx file: list imports, Create Mapping, CASS files and tables on a record. With several sheets you choose one; a mapping uses its Excel Sheet Name, and a table takes the first sheet whose headings match. Dates arrive as 2026-01-31, formulas as the result Excel saved last, and codes keep their leading zeros. The browser reads the file. Old .xls files and files with a password are refused. Limits: 10 MB and 20,000 rows; one import takes 5,000 rows.
- Chart Of Account Sequence: the first number for each account type, for all companies or for one. A new account without a code gets the next free number. Accounts that already exist keep their code.
- Email templates: Placeholders builds a field such as {{customer.contactPerson|customer}}, where the part after the line is used when the field is empty. Preview shows the template for a chosen record and names placeholders that do not exist. Nothing is sent. The same default text works in Word templates.
- Accounting reports open folded: one line per account, partner or tax, which opens into its entries with a running balance. Ledgers, statements, Trial Balance and Tax Report open on this month; Balance Sheet, aged and outstanding reports open as of today. A chosen fiscal year that does not hold today still sets the period.
- Payment terms set the due date of invoices (customer terms) and bills (vendor terms), also when typed in by hand: the latest line counts, with days after the invoice date, days after the end of the month, or a day of the current or following month. Credit days on the customer come first. The last line must be of the type Balance.
- Fiscal positions: the one on the partner, else the closest one with Detect Automatically (zip, state, country, country group, VAT). It replaces taxes on new lines and accounts in the ledger.
- Analytic default rules fill the analytic account of new invoice and bill lines; the rule that asks for most wins. A tag with a distribution shares a line between analytic accounts in the ledger.
- Product category income and expense accounts are used in the ledger and the reports. A journal with allowed account types or accounts refuses other accounts in journal entries.
- Add a Bank Account also creates a ledger account and a bank journal. Currencies with a fixed rate, or with Fetch Exchange Rate off, are skipped when rates are fetched.
- Account Finance Reports: sections with a code, date scope, account type or code prefix and a formula (sum, -sum, or codes such as INC - EXG). Open Report runs it, with comparison and journal filter where the report allows them.
- Organizations open grouped by party type. Next Activity is the first open activity of a record. The filters Customer Invoices and Vendor Bills show who was ever invoiced or billed us.
- Addresses of an organization have a type and a default. An invoice takes the invoice address, and a consignee the delivery address, before the main address.
- Schedules have times on ETD, ATD, ETA and ATA. An empty name becomes, for example, [77E] ABCD (AE → IN). SCAC, IATA and IMO numbers and the transit days are filled in when left empty. Source says whether a schedule was typed in or imported.
- A user can have allowed companies. The user then sees only records of those companies or of no company, and charges, storage and similar records follow the shipment, job or invoice they belong to. Reports and dashboards are closed for such a user, because their totals cover every company. No allowed companies means all of them. Administrators always see everything.
- A user can have a document approver, who must be marked as an approval authority. A quote sent for approval without an approver goes to that person.
- Tariffs are uploaded from an Excel or CSV file with one row for each charge. Rows below each other with the same tariff name, or no name, make one tariff. If one row is wrong, the whole tariff is left out and every row of it is reported.
- What we owe is negative in Vendor Statement, Outstanding Vendor Statement and Aged Payable, as in the ledger. Aged reports and outstanding statements count from the due date or the invoice date. Aged reports have five periods; Period Length in Days changes their size (30 when empty).
- Invoice Analysis: rows, optional columns, and a measure (untaxed total, average price, quantity, count, total, due), for customers or vendors, with a chart. By product category or analytic account it counts invoice lines instead of whole documents.
- Balance Sheet: accounts chosen on an asset count as fixed assets, those on a deferred expense as prepayments. Current year earnings follow the calendar year.
- Charge Wise Cost Analysis: by bill date the report also counts bills without a shipment or job, such as rent. Shipment Linked Data Only leaves them out.
- Analytic Account, Balance: its analytic items plus the income and less the costs booked on it up to today.

## Connections to outside systems

- Without an active connection every message keeps its simulated answer and says so. With one, a refusal or a lost answer is shown and never replaced by a simulated one.
- A message is Queued (being checked, or the answer was lost), Accepted or Rejected. Check Status asks again; Portlane also asks every minute for three days. Send Again builds the message from the current record.
- Carrier events update milestones every six hours. Dates typed by a person are not changed. Ports on the way do not count as origin or destination.
- A customer pays an open invoice on the provider's page. The payment is booked once, after the provider confirms it. If the amount differs or the invoice changed, a note on the invoice asks finance to act.
- A report schedule can upload its file to an SFTP folder. The file also stays under Download Report.
- After the password, staff choose the company and the fiscal year. The year sets the default period of reports.

### Layout sent to an e-invoice provider

`POST` to the address of the connection, as JSON: `version`, `country`, `type` (`invoice` or `credit_note`), `currency`, `originalNumber`, `originalReference`, `number`, `date`, `seller` and `buyer` (`name`, `taxNumber`, `registrationNumber`, `address`, `country`, buyer also `city`), `lines` (`description`, `quantity`, `price`, `amount`, `taxRate`, `serviceCode`), `taxable`, `tax`, `total`.

Expected answer: `status` (`accepted`, `cleared`, `reported` or `pending`; anything else is a refusal), `id`, `reference`, `qr`, and `message` for a refusal. For `pending`, Portlane calls `GET address/id` until the status changes.

## ETL templates and report layouts

- ETL Model Template: a Field Template lists the Excel columns, the field each one fills, a default value and whether the column must be in the file. Fill Field Template adds every field of the model, Download Template File gives an empty file with those columns. A mapping with a template takes its sheet name and columns from it; the template must be for the same model.
- Operation of the template: Create New adds every row, Force Update changes the record with the same Record Identifier Field (the name when empty) and adds the others, Skip Row leaves existing records alone. A row that fits several records fails. An ETL run counts created, updated, skipped and failed. Revoke Data deletes created records only; it does not undo updates.
- Report Type on Customer Wise Billing, Salesperson Wise, Tradeline Wise, Pending Carrier Invoice, Accounting Without Shipment and both aged reports: Summary gives totals only, Detail opens every line, empty gives totals that unfold.
- Consolidated House Shipment Report is grouped, by transport mode at first; with Charge Details its revenue and cost are those of one charge. Shipment Analysis starts by month, has a second level (Then By) and received amounts. Shipment Document Analysis counts, by month and product, shipments with a pending BL (no number, or not yet past Confirmed) and with pending supplier invoices (nothing billed, or a cost without a bill).
- Top bar, Conversations: chats of two colleagues (only the two can read them) and channels (all staff can read and write; anybody on the staff can add one). Tabs All, Chat and Channels, New message, unread count. New messages are fetched every few seconds. Portal users and API keys have no access. Messages on records stay on the record and are listed under All.
- Top bar, Activities: open activities of the user by kind of record, with Late, Today and Future counts that open the matching list. An activity on a record can be scheduled, marked as done at once, or done with the next one opened; the record history notes what was done.
- Preferences: picture, notification, language, time zone (of message times) and email signature; Account Security holds the password. Users cannot change their own name (record rules use it) or email (it is the sign-in). With notification By email, messages on followed records and new activities are noted as emailed (simulated) with the signature of the sender, and record messages leave the Conversations menu.
- Shortcuts: Ctrl+K search, Alt+S save, Alt+A edit, Alt+J discard, Alt+C create, Alt+Q list search, Alt+L list, Alt+K kanban, Alt+P and Alt+N previous and next, Alt+1 to 9 pages of the section. A button names its own key in aria-keyshortcuts. In the search, @ finds colleagues, # channels and / pages only.
- Company menu: one, several or all companies. Lists, dashboards and reports add the chosen companies up; charges between two chosen branches cancel out.
