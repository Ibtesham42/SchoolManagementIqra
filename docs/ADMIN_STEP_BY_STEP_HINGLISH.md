# School ERP: Admin ki step-by-step guide

Website: https://school-management-iqra.vercel.app
Admin login: https://school-management-iqra.vercel.app/admin/login

Button aur field ke naam English mein hain, kyunki screen par bhi wahi likhe hain. Phone par menu neeche hota hai; baaki items **More** mein milte hain.

---

## 0. Pehle yeh 3 baatein samajh lein

**1. Do alag logon ke login chahiye.** System kuch kaam ek hi insaan se poore nahi hone deta, Super Admin se bhi nahi:

| Kaam | Pehla insaan | Doosra insaan |
|---|---|---|
| Admission | Application banata hai | Approve karta hai |
| Salary | Propose karta hai | Approve karta hai |
| Monthly payroll | Prepare karta hai | Approve karta hai |
| Receipt cancel | Fees leta hai | Receipt cancel karta hai |

**2. Kaam isi order mein karein:** Settings → Session → Class → Section → Users → Staff → Admission → Roll number → Fees.

**3. Pehle nakli naam se test karein.** Student aur receipt ka record poori tarah delete nahi hota. Asli data se pehle Production ka backup bhi set hona chahiye; woh abhi set nahi hai.

---

## 1. School ki details bharein

> **Zaroori:** yeh pehle admission se PEHLE karein. **Short code** student ID mein jaata hai. Abhi woh `DEMO` hai, aur ek baar bani student ID kabhi nahi badalti.

1. Menu → **Settings** → **School profile**.
2. **School name** mein asli naam likhein.
3. **Short code** mein chhota code likhein, jaise `IQRA`.
4. Address, phone, email aur school ka samay bharein.
5. **Save school profile** dabayein.
6. Usi page par **Logo** upload karein.
7. **Student weekly off** aur **Staff weekly off** mein chhutti ka din chunein, phir **Save weekly off** dabayein.

---

## 2. Academic session banayein

1. **Settings** → **Academic sessions** (`/erp/settings/sessions`).
2. **New session** mein bharein:
   - **Name:** `2026-27`
   - **Starts:** jaise 1 April 2026
   - **Ends:** jaise 31 March 2027
3. **Create session** dabayein.
4. Dates dobara dekhein, phir **Activate** dabayein.
5. **Make current** dabayein.

**Dhyan dein:** **Close** mat dabaiye. Band kiya hua session dobara nahi khulta.

---

## 3. Class aur section banayein

### Class
1. Menu → **Classes** → tab **Classes** (`/erp/academic/classes`).
2. **New class** mein bharein:

| Field | Example |
|---|---|
| Class name | `Class 1` |
| Code | `C01` |
| Level | `1` (UKG 0, LKG −1, Nursery −2, Pre-nursery −3) |
| Display order | `1` (chhota number pehle dikhta hai) |
| Default section capacity | `40` |

3. **Create class** dabayein. Har class ke liye dohrayein.

### Section
1. Tab **Sections** (`/erp/academic/sections`).
2. **Add sections** mein class chunein.
3. **Section names** mein `A` ya `A, B` likhein. Jo pehle se bhara ho aur na chahiye, hata dein.
4. **Capacity** bharein aur **Add sections** dabayein.

---

## 4. Login (user) banayein

Yeh kaam Super Admin karta hai.

1. Menu → **Users** → **New user** (`/erp/users/new`).
2. **Full name** aur **Username** bharein. Username mein chhote letters, digits, dot, dash ya underscore.
3. **Roles** mein sahi role chunein:

| Role | Kaam |
|---|---|
| Principal | Admission, salary, payroll aur concession approve |
| School Admin | Admission, students, staff record, classes |
| Admission Officer | Admission form bharna, approve nahi |
| Accountant | Fees, receipt, payroll |
| HR Manager | Staff, attendance, salary |
| Teacher / Class Teacher | Apni class ki attendance, marks, homework |

4. **Create user** dabayein.
5. **Temporary password** sirf ek baar dikhega. Usi waqt likh lein aur us insaan ko khud dein.
6. Woh insaan pehle login par apna naya password banayega.

**Sabse pehle Principal ka login banayein**, warna admission approve nahi hoga. Login us asli insaan ka hi ho; ek hi insaan dono login chalaye to jaanch ka matlab nahi rehta.

**Password bhool gaye?** Users → us insaan ka naam → **Reset password**. Email abhi band hai, isliye "Forgot password" link kaam nahi karega.

---

## 5. Staff aur teacher jodein

### Step A: Department aur designation (ek hi baar)
1. Menu → **Staff** → tab **Departments**. Naam `Science`, code `SCI` → **Add department**.
2. Tab **Designations**. Naam `Teacher`, code `TCH`, **Staff type: Teaching** → **Add designation**.
3. Clerk, driver, peon ke liye **Non-teaching** designation banayein.

### Step B: Staff register karein
1. **Staff** → tab **Staff** → **Register employee** (`/erp/hr/employees/new`).
2. Form 4 hisson mein hai; **Next** dabate jayein:
   - **Personal:** naam, date of birth, gender
   - **Contact:** phone, address, emergency contact
   - **Employment:** department, designation, appointment type, joining date, reports to
   - **Review:** sab dobara dekhein
3. **Register employee** dabayein. Employee ID apne aap banti hai.

### Step C: Teacher ke liye 4 aur kaam
1. **Login banayein:** section 4 ki tarah, role **Teacher** ya **Class Teacher**.
2. **Login jodein:** Staff → teacher ka naam → **Login account** → account chunein → **Link account**. Iske bina teacher ko subject nahi milega.
3. **Teacher profile:** usi page par qualification, subjects aur experience bharein → **Save teacher profile**.
4. **Class teacher banayein** (agar chahiye): Classes → **Sections** → us section mein teacher chunein → **Assign class teacher**.

### Step D: Subject aur teacher
1. Classes → **Subjects** → naam, code, type → **Add subject**.
2. Classes → **Class subjects** → class chunein → subjects tick karein → **Add to class**.
3. Classes → **Teachers** → section chunein → har subject ke saamne teacher chunein → **Allocate**.

**Teacher list mein nahi dikh raha?** Teeno check karein: designation *Teaching* hai, employee active hai, login linked aur active hai.

---

## 6. Naya admission

### Step A: Application bharein (pehla insaan)
Menu → **Admissions** → New admission (`/erp/admissions/new`).

| Step | Kya bharein |
|---|---|
| 1. Student & class | Session, class, naam, date of birth, gender → **Create draft & continue** |
| 2. Parents / guardians | Kam se kam ek parent, 10 digit mobile, aur **ek primary contact** |
| 3. Contact & address | Ghar ka pata, state, 6 digit PIN code |
| 4. Previous school | Pehla admission ho to khaali chhod dein |
| 5. Photo & documents | Photo, birth certificate waghairah upload |
| 6. Review & submit | Sab jaanch kar **Submit application** |

Har step ke baad kaam save hota hai. Baad mein Admissions list se draft khol sakte hain. Submit ke baad edit nahi hota, jab tak approver wapas na bheje.

### Step B: Approve karein (doosra insaan)
1. **Principal** ya doosra **School Admin** apne login se aaye.
2. **Admissions** → application kholein.
3. Chahein to **Start review** dabayein.
4. **Section on approval** mein section chunein → **Save section**.
5. **Admission date** dekhein. Yeh session ki dates ke andar honi chahiye.
6. Bhai-behen pehle se school mein hain to parent ko **Link to …** se jodein, tabhi jab wahi insaan ho.
7. **Approve & register student** dabayein.

Ab student ko permanent **student ID** aur **admission number** mil jaata hai, aur woh **Students** list mein dikhta hai. Yeh wapas nahi hota.

- Galti ho to: kya theek karna hai likhkar **Return to draft**.
- Mana karna ho to: reason likhkar **Reject application**.

---

## 7. Roll number dein

1. Menu → **Roll numbers** (`/erp/students/registration`).
2. Session aur section chunein.
3. **Generate draft** dabayein. Number naam ke alphabetical order mein bante hain.
4. List jaanchein.
5. **Finalize** mein section ka code type karein → **Finalize roll numbers**.

Pehle section ke saare admission poore kar lein, phir finalize karein. Uske baad aane wale student ko agla number milta hai; purane number nahi badalte. Finalize Principal, Vice Principal ya Super Admin kar sakte hain.

---

## 8. Fees ka setup (ek hi baar)

Menu → **Fees**. Yeh Accountant ya Super Admin karta hai. Tabs isi order mein bharein.

### Step A: Fee heads
1. Tab **Fee heads**. Pehle number format bharein:
   - **Receipt number format:** `RCT/{YYYY}/{SEQ:5}`
   - **Invoice number format:** `INV/{SESSION}/{SEQ:5}`
2. **Save formats** dabayein. Iske bina invoice aur receipt nahi banegi.
3. Fee ke naam jodein, jaise `Tuition fee` (code `TUITION`, type Regular) ya `Admission fee` (type One-time, **Only students admitted this session**) → **Add fee head**.

### Step B: Installments & late fee
1. Tab **Installments & late fee**.
2. Name `April`, due date `10 April` → **Add installment**. Har mahine ya term ke liye dohrayein.
3. Late fee chahiye to rule bharein → **Save late fee rule**.

### Step C: Class fees
1. Tab **Class fees** → class chunein → naam `Class 1 fees`.
2. **Amounts** mein fee head, installment aur amount bharein.
3. Baaki mahino ke liye **Same amount for the other installments** dabayein.
4. **Add structure** dabayein.
5. List mein **Inactive** likha ho to **Make active** dabayein.

### Step D: Concession (agar deni ho)
Tab **Concessions** → concession banayein → student ke liye propose karein → doosra insaan **Approve** kare. Yeh invoice banane se **pehle** karein; purani invoice par nahi lagta.

---

## 9. Fees lena (payment)

### Step A: Invoice banayein
1. Fees → tab **Invoices**.
2. Session, class aur installment chunein → **Show**.
3. List aur total jaanchein.
4. **Issue … invoices** dabayein.

Naya student baad mein aaye to yahi dobara karein. Jinki invoice ban chuki hai unki dobara nahi banti.

### Step B: Paisa lein
1. Fees → tab **Collect**.
2. Student ka naam, student ID ya admission number likhkar khojein aur student kholein.
3. **Due today** mein kul baaki dikhega.
4. **Amount received** bharein. Kam amount bhi le sakte hain; paisa pehle sabse purani invoice mein jaata hai.
5. **Paid by** chunein. Cash ke alawa transaction ya cheque number bharna hoga.
6. **Payment date** dekhein (zyada se zyada 7 din purani).
7. **Collect ₹…** dabayein.

### Step C: Receipt dein
1. Fees → **Receipts** → receipt kholein.
2. **Print receipt (PDF)** dabayein. Doosri baar print par **DUPLICATE** likha aayega.

### Galat receipt ban gayi?
Receipts → receipt kholein → reason likhein → **Cancel receipt**. Yeh fees lene wala khud nahi kar sakta. Principal ya Super Admin se karwayein. Receipt delete nahi hoti, "Cancelled" ho jaati hai aur amount phir baaki dikhta hai.

**Yaad rakhein:** system paisa khud nahi kaatta. Pehle cash, UPI ya cheque lein, phir yahan entry karein.

---

## 10. Roz ki attendance

**Students:** Classes → tab **Attendance** → section aur date → sab pehle se Present hain, sirf absent ya late badlein → **Save attendance**.

**Staff:** Menu → **Staff attendance** → tab **Mark a day** → date chunein → bharkar save karein. Payroll ke liye poore mahine ki staff attendance zaroori hai.

---

## 11. Staff ki salary

### Setup (ek hi baar)
1. **Settings** → **Payroll: how pay is prorated** → chunein → **Save payroll basis**.
2. **Payroll** → **Salary components** → jaise `HRA` (Earning) ya `PF` (Deduction) → **Add component**.
3. **Salary structures** → jaise `Teaching staff` → components jodein → **Add structure**.
4. **Employee salaries** → employee → structure, **Monthly basic** aur mahina → **Propose salary**.
5. **Doosra insaan** (Principal) wahin **Approve** kare.

### Har mahine
1. Mahina khatam hone dein aur staff attendance poori karein.
2. **Payroll** → **Monthly payroll** → mahina → **Create payroll**.
3. Payroll kholein → **Prepare payroll** → har slip jaanchein.
4. **Doosra insaan** **Approve payroll** dabaye. Agar approver ki apni slip bhi usi payroll mein hai, to koi aur approver chahiye.
5. Salary bank ya cash se dein, phir payroll mein **Record full payment for all unpaid slips** dabayein (ya ek slip kholkar **Record payment**).

Principal ka login uske staff record se linked hona chahiye (section 5, Step C2), warna woh salary approve nahi kar payega.

---

## 12. Parents ka login

1. **Students** → **Parent portal accounts** (`/erp/students/portal-accounts`).
2. Session aur section chunein.
3. **Create missing accounts and print slips** dabayein.
4. PDF ki slip parent ko haath mein ya band lifafe mein dein.

Parent slip, bachche ki date of birth aur apne naye password se account chalu karta hai.

---

## 13. Message aaye to kya karein

| Message | Kya karein |
|---|---|
| No academic session is open for admissions | Section 2: session banakar Activate karein |
| No active class exists yet | Section 3: class banayein |
| This class has no sections… | Section 3: section jodein |
| You created this application, so it must be approved by another… | Principal ya doosre School Admin ke login se approve karein |
| The admission date must fall within the academic session | Date session ke andar rakhein |
| Set the receipt / invoice number format first | Section 8, Step A |
| This class has no active fee structure | Section 8, Step C |
| This student has nothing to pay | Pehle invoice banayein: section 9, Step A |
| Attendance … isn't complete | Us mahine ki staff attendance poori karein |
| Your login isn't linked to your staff record yet | Section 5, Step C2 |
| Koi menu nahi dikh raha | Us user ka role check karein |

---

## Pehle din ki checklist

- [ ] School ka naam aur short code (`DEMO` hata diya)
- [ ] Session Active aur Current
- [ ] Classes aur sections
- [ ] Principal ka login
- [ ] Departments aur designations
- [ ] Teachers register, login linked, subjects allocated
- [ ] Fee formats, heads, installments, class fees
- [ ] Ek nakli student: admission → approve → invoice → payment → receipt
