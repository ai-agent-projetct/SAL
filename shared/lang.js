// The built-in screen translations: English | Arabic | German. More texts, and corrections, go on the language record under Administration.
const TEXTS = `Dashboard|لوحة المعلومات|Übersicht
Operations|العمليات|Betrieb
Sales & CRM|المبيعات والعملاء|Vertrieb & CRM
Organizations|المؤسسات|Organisationen
Schedules|الجداول|Fahrpläne
Accounting|المحاسبة|Buchhaltung
ETL|استيراد البيانات|Datenimport
Administration|الإدارة|Verwaltung
Action Centre|مركز المهام|Aufgabenzentrale
Shipment Dashboard|لوحة الشحنات|Sendungsübersicht
Quote Dashboard|لوحة عروض الأسعار|Angebotsübersicht
Onboarding Dashboard|لوحة تسجيل العملاء|Aufnahmeübersicht
Carrier Booking Dashboard|لوحة حجوزات الناقل|Buchungsübersicht
House Shipment|شحنة فرعية|Haussendung
Master Shipment|شحنة رئيسية|Mastersendung
Service Job|أمر خدمة|Serviceauftrag
Opportunity|فرصة|Verkaufschance
Quotes|عروض الأسعار|Angebote
Carrier Bookings|حجوزات الناقل|Frachtführerbuchungen
Trips|الرحلات|Fahrten
Warehouse Stock|مخزون المستودع|Lagerbestand
Transport & Warehouse|النقل والمستودعات|Transport & Lager
Reporting|التقارير|Berichte
Reports|التقارير|Berichte
Configuration|الإعدادات|Konfiguration
Configurations|الإعدادات|Konfiguration
Sales|المبيعات|Vertrieb
Leads|العملاء المحتملون|Leads
Rate Requests|طلبات الأسعار|Ratenanfragen
Customers|العملاء|Kunden
Vendors|الموردون|Lieferanten
Pro Forma Invoice|فاتورة مبدئية|Proforma-Rechnung
Customer Invoices|فواتير العملاء|Kundenrechnungen
Credit Notes|إشعارات دائنة|Gutschriften
Receipts|المقبوضات|Zahlungseingänge
Products|المنتجات|Produkte
Bills|فواتير الموردين|Eingangsrechnungen
Vendor Payments|مدفوعات الموردين|Lieferantenzahlungen
Journal Entries|قيود اليومية|Buchungssätze
Assets|الأصول|Anlagen
Balance Sheet|الميزانية العمومية|Bilanz
Profit & Loss|الأرباح والخسائر|Gewinn & Verlust
General Ledger|دفتر الأستاذ|Hauptbuch
Trial Balance|ميزان المراجعة|Saldenliste
Tax Report|تقرير الضرائب|Steuerbericht
Settings|الإعدادات|Einstellungen
Payment Terms|شروط الدفع|Zahlungsbedingungen
Taxes|الضرائب|Steuern
Price Lists|قوائم الأسعار|Preislisten
Currencies|العملات|Währungen
Languages|اللغات|Sprachen
Users|المستخدمون|Benutzer
Groups|المجموعات|Gruppen
Companies|الشركات|Firmen
Countries|الدول|Länder
Ports|الموانئ|Häfen
Sailing Schedules|جداول الإبحار|Schiffsfahrpläne
Air Schedules|جداول الطيران|Flugpläne
Create Mapping|إنشاء مطابقة|Zuordnung anlegen
Create|إنشاء|Anlegen
Edit|تعديل|Bearbeiten
Save|حفظ|Speichern
Saving|جارٍ الحفظ|Speichert
Discard|تجاهل|Verwerfen
Delete|حذف|Löschen
Duplicate|نسخ|Duplizieren
Import|استيراد|Importieren
Export|تصدير|Exportieren
Print|طباعة|Drucken
Action|إجراء|Aktion
Filters|عوامل التصفية|Filter
Group by|تجميع حسب|Gruppieren nach
Favourites|المفضلة|Favoriten
Clear|مسح|Leeren
Close|إغلاق|Schließen
Copy|نسخ|Kopieren
Share|مشاركة|Teilen
Today|اليوم|Heute
Loading|جارٍ التحميل|Lädt
Message|رسالة|Nachricht
Note|ملاحظة|Notiz
Activity|نشاط|Aktivität
Customer|العميل|Kunde
Vendor Bills|فواتير الموردين|Eingangsrechnungen
Invoices|الفواتير|Rechnungen
Debit Notes|إشعارات مدينة|Belastungsanzeigen
Pro Forma Invoices|الفواتير المبدئية|Proforma-Rechnungen
House Shipments|الشحنات الفرعية|Haussendungen
Service Jobs|أوامر الخدمة|Serviceaufträge
Revenue Charges|رسوم الإيراد|Erlöspositionen
Cost Charges|رسوم التكلفة|Kostenpositionen
Profitability|الربحية|Rentabilität
Files|الملفات|Dateien
Planned|مخطط|Geplant
Done|تم|Erledigt
Follow|متابعة|Folgen
Unfollow|إلغاء المتابعة|Nicht mehr folgen
Sign out|تسجيل الخروج|Abmelden
Change password|تغيير كلمة المرور|Passwort ändern
Language|اللغة|Sprache
Find a page|ابحث عن صفحة|Seite suchen
Pinned|المثبتة|Angeheftet
Go to page or record|انتقل إلى صفحة أو سجل|Seite oder Datensatz öffnen
All companies|كل الشركات|Alle Firmen
Calendar year|السنة الميلادية|Kalenderjahr
Conversations|المحادثات|Unterhaltungen
Add a line|إضافة سطر|Zeile hinzufügen
Upload File|رفع ملف|Datei hochladen
Download CSV|تنزيل CSV|CSV herunterladen
More columns|أعمدة أكثر|Mehr Spalten
Fewer columns|أعمدة أقل|Weniger Spalten
No lines|لا توجد أسطر|Keine Zeilen
Name|الاسم|Name
Code|الرمز|Code
Reference|المرجع|Referenz
Date|التاريخ|Datum
Due Date|تاريخ الاستحقاق|Fälligkeit
Status|الحالة|Status
Company|الشركة|Firma
Address|العنوان|Adresse
City|المدينة|Stadt
Country|الدولة|Land
Email|البريد الإلكتروني|E-Mail
Phone|الهاتف|Telefon
Mobile|الجوال|Mobil
Contact Person|جهة الاتصال|Ansprechpartner
Type|النوع|Typ
Description|الوصف|Beschreibung
Remarks|ملاحظات|Bemerkungen
Notes|ملاحظات|Notizen
Currency|العملة|Währung
Amount|المبلغ|Betrag
Total|الإجمالي|Gesamt
Paid|مدفوع|Bezahlt
Sales Agent|مندوب المبيعات|Vertriebsmitarbeiter
Transport Mode|وسيلة النقل|Transportart
Shipment Type|نوع الشحنة|Sendungsart
Cargo Type|نوع البضاعة|Ladungsart
Service Mode|نمط الخدمة|Servicemodus
Incoterms|شروط التسليم|Incoterms
Shipper|الشاحن|Versender
Consignee|المرسل إليه|Empfänger
Origin|المنشأ|Abgangsort
Destination|الوجهة|Zielort
Origin Port|ميناء المنشأ|Abgangshafen
Destination Port|ميناء الوصول|Zielhafen
Pickup Address|عنوان الاستلام|Abholadresse
Delivery Address|عنوان التسليم|Lieferadresse
Packs|الطرود|Packstücke
Gross Weight|الوزن الإجمالي|Bruttogewicht
Net Weight|الوزن الصافي|Nettogewicht
Volume|الحجم|Volumen
Chargeable Weight|الوزن المحتسب|Frachtpflichtiges Gewicht
Commodity|السلعة|Ware
Parties|الأطراف|Beteiligte
Packages|الطرود|Packstücke
General details|تفاصيل عامة|Allgemeine Angaben
Journal Items|بنود اليومية|Buchungszeilen
Draft|مسودة|Entwurf
Created|تم الإنشاء|Angelegt
Booked|محجوز|Gebucht
Confirmed|مؤكد|Bestätigt
In Transit|في الطريق|Unterwegs
Arrived|وصلت|Angekommen
Completed|مكتمل|Abgeschlossen
Cancelled|ملغى|Storniert
Job Close|إغلاق الملف|Auftrag geschlossen
To Approve|بانتظار الموافقة|Zur Freigabe
Approved|معتمد|Freigegeben
Sent|مرسل|Gesendet
Accepted|مقبول|Angenommen
Rejected|مرفوض|Abgelehnt
Expired|منتهي|Abgelaufen
Invoiced|مفوتر|Berechnet
Posted|مرحّل|Gebucht
Change Status|تغيير الحالة|Status ändern
Send for Approval|إرسال للموافقة|Zur Freigabe senden
Approve|موافقة|Freigeben
Reject|رفض|Ablehnen
Cancel|إلغاء|Stornieren
Publish Quote|نشر العرض|Angebot veröffentlichen
Create Pro Forma|إنشاء فاتورة مبدئية|Proforma anlegen
Create Vendor Bill|إنشاء فاتورة مورد|Eingangsrechnung anlegen
Create Invoice|إنشاء فاتورة|Rechnung anlegen
Register Payment|تسجيل دفعة|Zahlung erfassen
Send & Print|إرسال وطباعة|Senden & drucken
Generate Payment Link|إنشاء رابط دفع|Zahlungslink erzeugen
Add Credit Note|إضافة إشعار دائن|Gutschrift anlegen
Reset to Draft|إعادة إلى مسودة|Auf Entwurf zurücksetzen`
const rows = TEXTS.split('\n').map(l => l.split('|'))
export const WORDS = { ar: Object.fromEntries(rows.map(r => [r[0], r[1]])), de: Object.fromEntries(rows.map(r => [r[0], r[2]])) }
