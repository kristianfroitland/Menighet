---
tittel: Data processing agreement for Showflow
versjon: 1.0
gjelder-fra:
status: utkast
---

This is a translation of the Norwegian original. If the two differ, the Norwegian text applies.

The agreement applies between the church or organisation that uses Showflow ("the Customer", controller) and WLG Media, org. no. 918 682 341 ("the Supplier", processor). It is part of the agreement on Showflow, together with the [terms](/terms), and meets the requirements in Article 28 of the General Data Protection Regulation (GDPR).

## 1. What the agreement covers

The Supplier processes personal data on behalf of the Customer in order to provide Showflow. Appendix 1 describes the purpose, who the data is about, and which data it is. The Customer decides the purpose of the processing and is responsible for it being lawful.

## 2. Instructions

1. The Supplier only processes the data on the Customer's documented instructions. The agreement, the Customer's settings in the service and what the Customer and the users do there are the Customer's instructions.
2. The Supplier does not use the data for its own purposes.
3. If the Supplier believes an instruction is in breach of the data protection rules, the Supplier tells the Customer without delay.
4. If the law requires the Supplier to process the data in another way, the Supplier tells the Customer first, unless the law forbids it.

## 3. Confidentiality

Everyone at the Supplier who has access to the data has a duty of confidentiality. It also applies after the agreement has ended.

## 4. The Supplier's access

The Supplier's personnel only enter the Customer's Showflow when it is needed for support, operations or fixing errors. What is done there is recorded in the Customer's activity log and marked "support".

## 5. Security

1. The Supplier has the measures listed in Appendix 2, and keeps a level of security that fits the risk (GDPR Article 32).
2. The Supplier can change the measures when the level of security does not become lower.

## 6. Sub-processors

1. The Customer accepts that the Supplier uses the sub-processors in Appendix 3.
2. The Supplier notifies the Customer's administrators at least 30 days before a sub-processor is added or replaced. The Customer can object within that time when there is a reasonable ground. If the parties do not agree, the Customer can terminate the agreement with effect from the change.
3. The Supplier imposes the same obligations on the sub-processors as follow from this agreement, and is liable to the Customer for what they do.

## 7. Transfers out of the EEA

Data is only transferred out of the EEA when there is a valid transfer basis under GDPR Chapter V. Appendix 3 shows where each sub-processor processes data, and which basis is used.

## 8. Help to the Customer

1. **The data subjects' rights.** If the Supplier receives a request from a person about data in the Customer's Showflow, it is passed on to the Customer without delay. The Customer can itself see, correct, export and delete data in the service. The Supplier helps when the Customer cannot do it itself.
2. **The Customer's other obligations.** The Supplier gives the Customer the information the Customer needs to assess the security, report breaches and assess the consequences for privacy (GDPR Articles 32 to 36).
3. Help beyond what the service itself provides can be invoiced by time spent when the parties have agreed so in advance.

## 9. Security breaches

1. The Supplier notifies the Customer's administrators without undue delay, and no later than 48 hours after the Supplier became aware of a breach that concerns the Customer's data.
2. The notice says what has happened, which data and roughly how many people it concerns, which consequences it can have, and what the Supplier has done and will do.
3. If not everything is known at once, the information is given as it becomes known.
4. The Supplier does not notify the data protection authority or the data subjects on the Customer's behalf unless the Customer asks for it.

## 10. Information and audit

1. The Supplier gives the Customer the information needed to show that the agreement and GDPR Article 28 are followed.
2. The Customer can carry out an audit once a year, and otherwise when a security breach gives reason for it. The audit is announced at least 30 days in advance. It must not give access to other customers' data.
3. Each party covers its own costs for the audit. Whoever carries out the audit for the Customer has a duty of confidentiality.

## 11. When the agreement has ended

1. The Customer can ask for a handover of the data within 30 days after termination. The handover is a zip file with the data and the files. Private conversations, personal notes and design orders are not included.
2. The Supplier deletes the Customer's data no later than 60 days after termination. Backups are deleted as they are replaced, no later than 14 months after that.
3. Data the Supplier is required by law to keep is deleted when the obligation has ended.

## 12. Liability

The limitations of liability in the terms also apply to this agreement. They do not limit the liability the parties have directly towards the data subjects under GDPR Article 82.

## 13. Duration and changes

1. The agreement applies as long as the Supplier processes personal data for the Customer.
2. The Supplier can change the agreement when the law or the service requires it, with at least 30 days' notice to the Customer's administrators.
3. The agreement is governed by Norwegian law, and disputes are solved as the terms say.

## 14. Entering into the agreement

The agreement was entered into electronically when the Customer accepted the terms for Showflow. The Supplier sends a signed copy when the Customer asks for it.

---

## Appendix 1: The processing

**Purpose.** Provide Showflow to the Customer: plan services and scheduling, show run sheets and sheet music, let the users write to each other, and notify them by email, in the calendar and with push notifications.

**What is done with the data.** Storage, display to those who have access, sending of email and notifications, disclosure to systems the Customer has connected (API and webhooks), backup and deletion.

**Duration.** As long as the agreement on Showflow lasts, and until the data is deleted under section 11.

**Who the data is about.** Staff, volunteers and others the Customer adds as users. Some of them may be under 18. In addition, people the users themselves mention in text fields.

**Types of data.**

- name, email address and phone number
- language, access level and whether the account is active
- tasks and roles, which services the person is scheduled for, and answers to requests
- absence the person has registered, with an optional note
- messages, notes, comments, orders and files the users add
- a note the Customer's administrator can write about the person
- push subscription (technical address and the name of the device) and the time the calendar was last fetched
- activity log: who has changed what

**Special categories.** That a person is listed in a church's Showflow can say something about religious belief. The Customer is responsible for there being a legal basis, also under GDPR Article 9. The service does not ask for health data or other special categories. Text fields can still contain what the users choose to write, and the Customer should ask them to be careful.

**Children.** The Sunday school module registers themes and scheduling, not the children's names.

## Appendix 2: Security measures

**Encryption**

- All traffic is encrypted with HTTPS, also between Cloudflare and the server.
- Passwords are stored as one-way codes (bcrypt), never in plain text.
- Two-factor keys and secrets for sign-in with Google and Microsoft are encrypted in the database (AES-256-GCM).

**Access**

- Each customer's data is separated from the others' in every query to the database.
- Four access levels: administrator, staff, service leader and member. Level and status are read from the database on every request.
- Two-factor is available to everyone who signs in with a password. Repeated wrong passwords give a lockout.
- A password change signs out all other sessions. A deactivated user loses access at once.
- At the Supplier, only those who need it for operations and support have access to servers and the database.
- API keys are stored only as a one-way code, and each key may only read and change what the administrator has chosen. Lys signs in with the person's account, and the person's role and status are checked on every request. Webhooks are only sent to public https addresses, and every message is signed.

**Protection against attacks**

- Protection against forged requests (CSRF) and injected scripts (content security policy).
- Uploaded files are checked for type and content.
- Limits on the number of attempts at sign-in, forms and the API.
- Cloudflare stops overload attacks before they reach the server.

**Logging and monitoring**

- Activity log per customer, kept for 12 months. The Supplier's access is marked "support".
- Error log without email addresses and keys, kept for 90 days.
- The service is checked every minute, and the Supplier is alerted when it does not answer.

**Backup**

- A copy of the database and the files is taken every night, and of the whole server every night. The copies are stored on a separate storage unit of the Supplier's own in Norway.
- The copies of the database and the files are kept for five days. Of the server copies, the last few days are kept, and one copy per week, month and year. The oldest is up to 14 months old.
- Restoring from a real copy has been tried, most recently on 31 October 2026.

**Development**

- More than 3,000 automatic checks must pass before a new version can be released. The separation between customers is among what is tested.
- The software the service is built on is checked for known vulnerabilities with every version.

**Physical security**

- The servers are owned and run by the Supplier itself and are located in Norway.

## Appendix 3: Sub-processors

The Supplier owns and runs the servers, the database and the backups itself. They are located in Norway. In addition, these sub-processors are used:

| Sub-processor | What they do | Data | Location | Transfer basis |
|---|---|---|---|---|
| Cloudflare, Inc., USA | Network and protection against attacks. The traffic passes encrypted through Cloudflare | Everything sent between the user and the service | Globally, including the USA | The European Commission's standard contractual clauses and the EU–US Data Privacy Framework |
| Sand Dune Mail Ltd (SMTP2GO), New Zealand | Sends email from the service | The recipient's name and email address, and the content of the email | The EEA and New Zealand | The European Commission's adequacy decision for New Zealand |

**Other recipients.** Push notifications are delivered through the service of whoever made the user's browser or phone (Apple, Google or Mozilla). The content is encrypted, so they cannot read it. Sign-in with Google or Microsoft uses the Customer's own setup with that provider. If the Customer has created API keys or webhooks (Settings → Integrations), data is fetched by or sent to the systems the Customer has chosen, on the Customer's instructions. Those systems are not the Supplier's sub-processors.
