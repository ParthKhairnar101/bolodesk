import crypto from 'node:crypto';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import type {
  BusinessConfig,
  ConversationSession,
  DemoWorkspace,
  ServiceRequestRecord,
  SupportedLanguage,
} from './types.ts';

export const DEMO_END_RETENTION_MS = 30_000;
export const ABANDONED_DRAFT_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours inactivity for unstarted drafts

let dbInstance: Database.Database | null = null;
let demoCleanupTimer: NodeJS.Timeout | null = null;
const recentlyExpiredTokens = new Set<string>();

export function getDatabasePath(): string {
  const configured = process.env.DATABASE_PATH;
  if (configured && configured.trim().length > 0) {
    return path.resolve(process.cwd(), configured.trim());
  }
  return path.resolve(process.cwd(), 'data', 'bolodesk.db');
}

export function stopDemoCleanupTimer(): void {
  if (demoCleanupTimer) {
    clearInterval(demoCleanupTimer);
    demoCleanupTimer = null;
  }
}

export function closeDb(): void {
  stopDemoCleanupTimer();
  recentlyExpiredTokens.clear();
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
  }
}

export function getDb(): Database.Database {
  if (dbInstance) {
    return dbInstance;
  }

  const dbPath = getDatabasePath();
  const dir = path.dirname(dbPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');

  db.exec(`
    CREATE TABLE IF NOT EXISTS businesses (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      config_json TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS conversations (
      id TEXT PRIMARY KEY,
      business_id TEXT NOT NULL,
      language TEXT NOT NULL,
      state TEXT NOT NULL,
      active_request_type_id TEXT,
      collected_data_json TEXT NOT NULL,
      field_states_json TEXT NOT NULL DEFAULT '{}',
      pending_field_key TEXT,
      pending_address_detail_key TEXT,
      asked_optional_keys_json TEXT NOT NULL DEFAULT '[]',
      messages_json TEXT NOT NULL,
      linked_request_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (business_id) REFERENCES businesses(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS service_requests (
      id TEXT PRIMARY KEY,
      business_id TEXT NOT NULL,
      conversation_id TEXT NOT NULL,
      request_type_id TEXT NOT NULL,
      request_type_name TEXT NOT NULL,
      customer_name TEXT NOT NULL,
      customer_phone TEXT NOT NULL,
      language TEXT NOT NULL,
      status TEXT NOT NULL,
      escalation_reason TEXT,
      owner_note TEXT,
      fields_json TEXT NOT NULL,
      transcript_json TEXT NOT NULL,
      timeline_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (business_id) REFERENCES businesses(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS app_migrations (
      id TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS demo_workspaces (
      id TEXT PRIMARY KEY,
      token TEXT NOT NULL UNIQUE,
      customer_key TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL,
      origin TEXT,
      setup_language TEXT NOT NULL,
      draft_business_json TEXT NOT NULL,
      setup_messages_json TEXT NOT NULL,
      missing_fields_json TEXT NOT NULL DEFAULT '[]',
      pending_suggestions_json TEXT NOT NULL DEFAULT '{"faqs":[],"fields":[]}',
      confirmed_business_json TEXT,
      active_conversation_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      ended_at TEXT,
      expires_at TEXT,
      last_activity_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS demo_conversations (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      business_id TEXT NOT NULL,
      language TEXT NOT NULL,
      state TEXT NOT NULL,
      active_request_type_id TEXT,
      collected_data_json TEXT NOT NULL,
      field_states_json TEXT NOT NULL DEFAULT '{}',
      pending_field_key TEXT,
      pending_address_detail_key TEXT,
      asked_optional_keys_json TEXT NOT NULL DEFAULT '[]',
      messages_json TEXT NOT NULL,
      linked_request_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (workspace_id) REFERENCES demo_workspaces(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS demo_requests (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      business_id TEXT NOT NULL,
      conversation_id TEXT NOT NULL,
      request_type_id TEXT NOT NULL,
      request_type_name TEXT NOT NULL,
      customer_name TEXT NOT NULL,
      customer_phone TEXT NOT NULL,
      language TEXT NOT NULL,
      status TEXT NOT NULL,
      escalation_reason TEXT,
      owner_note TEXT,
      fields_json TEXT NOT NULL,
      transcript_json TEXT NOT NULL,
      timeline_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (workspace_id) REFERENCES demo_workspaces(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_requests_business_status
      ON service_requests (business_id, status, updated_at DESC);

    CREATE INDEX IF NOT EXISTS idx_conversations_business
      ON conversations (business_id, updated_at DESC);

    CREATE UNIQUE INDEX IF NOT EXISTS idx_demo_workspaces_token
      ON demo_workspaces (token);

    CREATE INDEX IF NOT EXISTS idx_demo_workspaces_expiry
      ON demo_workspaces (status, expires_at, last_activity_at);

    CREATE INDEX IF NOT EXISTS idx_demo_conversations_workspace
      ON demo_conversations (workspace_id, updated_at DESC);

    CREATE INDEX IF NOT EXISTS idx_demo_requests_workspace
      ON demo_requests (workspace_id, updated_at DESC);
  `);

  // Non-destructive column additions for pre-existing SQLite databases
  const convCols = db
    .prepare('PRAGMA table_info(conversations)')
    .all() as Array<{ name: string }>;
  const convColNames = new Set(convCols.map((c) => c.name));
  if (!convColNames.has('field_states_json')) {
    db.exec(`ALTER TABLE conversations ADD COLUMN field_states_json TEXT NOT NULL DEFAULT '{}'`);
  }
  if (!convColNames.has('pending_address_detail_key')) {
    db.exec(`ALTER TABLE conversations ADD COLUMN pending_address_detail_key TEXT`);
  }

  const demoWsCols = db
    .prepare('PRAGMA table_info(demo_workspaces)')
    .all() as Array<{ name: string }>;
  const demoWsColNames = new Set(demoWsCols.map((c) => c.name));
  if (!demoWsColNames.has('customer_key')) {
    db.exec(`ALTER TABLE demo_workspaces ADD COLUMN customer_key TEXT NOT NULL DEFAULT ''`);
  }
  if (!demoWsColNames.has('pending_suggestions_json')) {
    db.exec(
      `ALTER TABLE demo_workspaces ADD COLUMN pending_suggestions_json TEXT NOT NULL DEFAULT '{"faqs":[],"fields":[]}'`
    );
  }

  dbInstance = db;
  seedInitialDataIfEmpty(db);
  migrateSeededArogyaBusinessIfNeeded(db);
  cleanupExpiredDemoWorkspaces(new Date(), db);
  return db;
}

export function createSampleBusinessConfig(): BusinessConfig {
  const now = new Date().toISOString();
  return {
    id: 'biz_arogya_dental',
    name: 'Arogya Care Dental & Diagnostics',
    category: 'Healthcare & Clinic',
    tagline: 'Neighbourhood dental care and same-day diagnostic consultations',
    description:
      'Trusted family dental clinic in Indiranagar offering preventive check-ups, painless root canal care, scaling, and digital dental X-rays with evening and Saturday appointments.',
    address: '100 Feet Road, HAL 2nd Stage, Indiranagar, Bengaluru 560038',
    phone: '+91 80 4123 7890',
    supportedLanguages: ['en', 'hi', 'hinglish', 'mr'],
    operatingHours: [
      { day: 'Monday', open: '09:30', close: '20:00', closed: false },
      { day: 'Tuesday', open: '09:30', close: '20:00', closed: false },
      { day: 'Wednesday', open: '09:30', close: '20:00', closed: false },
      { day: 'Thursday', open: '09:30', close: '20:00', closed: false },
      { day: 'Friday', open: '09:30', close: '20:00', closed: false },
      { day: 'Saturday', open: '09:30', close: '18:30', closed: false },
      { day: 'Sunday', open: '10:00', close: '13:00', closed: true },
    ],
    services: [
      {
        id: 'srv_consultation',
        name: 'General Dental Consultation',
        description: 'Complete oral check-up with treatment plan and doctor consultation.',
        duration: '20 mins',
        price: 'Rs. 400',
        keywords: ['checkup', 'check-up', 'consultation', 'doctor', 'dikhaana', 'daant', 'tooth'],
      },
      {
        id: 'srv_scaling',
        name: 'Teeth Cleaning & Polishing',
        description: 'Ultrasonic plaque and tartar removal with gentle enamel polishing.',
        duration: '35 mins',
        price: 'Rs. 1,200',
        keywords: ['cleaning', 'scaling', 'polish', 'safai', 'plaque', 'stain'],
      },
      {
        id: 'srv_root_canal',
        name: 'Root Canal Assessment',
        description: 'Diagnostic evaluation and single-sitting or multi-sitting RCT planning.',
        duration: '45 mins',
        price: 'Rs. 4,500 onwards',
        keywords: ['root canal', 'rct', 'cavity', 'keeda', 'filling', 'dard'],
      },
      {
        id: 'srv_xray',
        name: 'Digital Dental X-Ray (RVG)',
        description: 'Low-radiation digital imaging ready in 5 minutes.',
        duration: '10 mins',
        price: 'Rs. 350',
        keywords: ['xray', 'x-ray', 'scan', 'rvg', 'photo'],
      },
    ],
    faqs: [
      {
        id: 'faq_fee',
        question: 'What is the consultation fee?',
        answer:
          'A general dental consultation is Rs. 400, which includes a full oral check-up and treatment estimate. Digital X-rays, if needed, are Rs. 350.',
        answerHi:
          'सामान्य डेंटल कंसल्टेशन शुल्क 400 रुपये है, जिसमें पूरी मौखिक जाँच और उपचार का अनुमान शामिल है। आवश्यकता पड़ने पर डिजिटल एक्स-रे का शुल्क 350 रुपये है।',
        answerHinglish:
          'General dental consultation fee Rs. 400 hai, jisme full oral check-up aur treatment estimate shamil hai. Agar digital X-ray ki zaroorat ho toh woh Rs. 350 ka hota hai.',
        answerMr:
          'सामान्य डेंटल तपासणी (कन्सल्टेशन) शुल्क ४०० रुपये आहे, ज्यामध्ये संपूर्ण मौखिक तपासणी आणि उपचाराचा अंदाज समाविष्ट आहे. गरज असल्यास डिजिटल एक्स-रेचे शुल्क ३५० रुपये आहे.',
        keywords: [
          'fee',
          'fees',
          'price',
          'cost',
          'charge',
          'charges',
          'kitna',
          'paisa',
          'kharcha',
          'rupees',
          'परामर्श',
          'शुल्क',
          'फीस',
          'कितना',
          'कितनी',
          'कंसल्टेशन',
          'डॉक्टर फीस',
          'फी',
          'तपासणी',
          'खर्च',
          'किती',
        ],
      },
      {
        id: 'faq_walkin',
        question: 'Do you accept walk-in patients or only appointments?',
        answer:
          'We recommend booking a slot in advance so you do not have to wait, especially in the evenings. Walk-ins are accommodated between scheduled visits.',
        answerHi:
          'हम पहले से अपॉइंटमेंट स्लॉट बुक करने की सलाह देते हैं ताकि आपको इंतज़ार न करना पड़े, खासकर शाम के समय। निर्धारित विज़िट के बीच वॉक-इन मरीज़ों को भी देखा जाता है।',
        answerHinglish:
          'Hum recommend karte hain ki aap pehle se slot book kar lein taaki aapko wait na karna pade, khaaskar shaam ko. Scheduled visits ke beech mein walk-in patients ko bhi dekha jata hai.',
        answerMr:
          'आम्ही विशेषतः संध्याकाळच्या वेळेत वाट पाहू नये म्हणून आधीच अपॉइंटमेंट स्लॉट बुक करण्याचा सल्ला देतो. नियोजित भेटींच्या दरम्यान वॉक-इन रुग्णांनाही तपासले जाते.',
        keywords: ['walk-in', 'walkin', 'appointment', 'bina', 'wait', 'direct', 'aa sakte', 'वॉक-इन', 'थेट'],
      },
      {
        id: 'faq_payment',
        question: 'What payment methods are accepted?',
        answer:
          'We accept UPI (Google Pay, PhonePe, Paytm), debit/credit cards, and cash at the front desk. Itemised receipts are provided for insurance claims.',
        answerHi:
          'हम फ्रंट डेस्क पर UPI (Google Pay, PhonePe, Paytm), डेबिट/क्रेडिट कार्ड और नकद भुगतान स्वीकार करते हैं। बीमा क्लेम के लिए विस्तृत रसीद दी जाती है।',
        answerHinglish:
          'Hum front desk par UPI (Google Pay, PhonePe, Paytm), debit/credit card aur cash accept karte hain. Insurance claim ke liye proper bill bhi diya jata hai.',
        answerMr:
          'आम्ही फ्रंट डेस्कवर UPI (Google Pay, PhonePe, Paytm), डेबिट/क्रेडिट कार्ड आणि रोख रक्कम स्वीकारतो. विमा क्लेमसाठी सविस्तर बिल दिले जाते.',
        keywords: ['upi', 'gpay', 'phonepe', 'card', 'cash', 'payment', 'pay', 'insurance', 'bill', 'पैसे', 'पेमेंट'],
      },
      {
        id: 'faq_parking',
        question: 'Is parking available near the clinic?',
        answer:
          'Yes, two-wheeler parking is available right outside the clinic entrance, and paid street parking is available along 12th Main Road.',
        answerHi:
          'जी हाँ, क्लिनिक के प्रवेश द्वार के ठीक बाहर दोपहिया वाहन पार्किंग उपलब्ध है, और 12th Main Road पर पेड स्ट्रीट पार्किंग मिल जाती है।',
        answerHinglish:
          'Haan, clinic ke gate ke bilkul bahar two-wheeler parking available hai, aur 12th Main Road par paid street parking mil jati hai.',
        answerMr:
          'होय, क्लिनिकच्या प्रवेशद्वाराजवळ दुचाकी पार्किंग उपलब्ध आहे आणि १२थ मेन रोडवर पेड स्ट्रीट पार्किंग मिळते.',
        keywords: ['parking', 'car', 'bike', 'scooter', 'address', 'location', 'kahan', 'kidhar', 'पार्किंग', 'पत्ता', 'कुठे'],
      },
    ],
    requestTypes: [
      {
        id: 'req_appointment',
        name: 'Appointment Booking',
        description: 'Schedule a clinic visit for a dental check-up, cleaning, X-ray, or consultation.',
        keywords: [
          'book',
          'booking',
          'appointment',
          'slot',
          'visit',
          'schedule',
          'milna',
          'aana',
          'karna',
          'karwana',
          'chahiye',
        ],
        confirmationLabel: 'Clinic Appointment Request',
        fields: [
          {
            key: 'patient_name',
            label: 'Patient Full Name',
            type: 'text',
            required: true,
            placeholder: 'e.g., Rohan Kulkarni',
            options: [],
            promptEn: 'Could you please share the patient’s full name?',
            promptHi: 'कृपया मरीज़ का पूरा नाम बताएं।',
            promptHinglish: 'Patient ka poora naam bata dijiye please.',
            promptMr: 'कृपया रुग्णाचे पूर्ण नाव सांगा.',
          },
          {
            key: 'mobile_number',
            label: 'Mobile Number',
            type: 'phone',
            required: true,
            placeholder: 'Enter mobile number',
            options: [],
            promptEn: 'What mobile number should we use for confirmation updates?',
            promptHi: 'पुष्टि संदेश भेजने के लिए कृपया अपना मोबाइल नंबर बताएं।',
            promptHinglish: 'Confirmation ke liye apna mobile number share kar dijiye.',
            promptMr: 'पुष्टीच्या माहितीसाठी कृपया तुमचा मोबाईल नंबर सांगा.',
          },
          {
            key: 'service_name',
            label: 'Service Needed',
            type: 'select',
            required: true,
            placeholder: 'Select a service',
            options: [
              'General Dental Consultation',
              'Teeth Cleaning & Polishing',
              'Root Canal Assessment',
              'Digital Dental X-Ray (RVG)',
            ],
            promptEn:
              'Which service would you like to book? (General Dental Consultation, Teeth Cleaning & Polishing, Root Canal Assessment, or Digital Dental X-Ray)',
            promptHi:
              'आप कौन-सी सेवा बुक करना चाहते हैं? (General Dental Consultation, Teeth Cleaning & Polishing, Root Canal Assessment, या Digital Dental X-Ray)',
            promptHinglish:
              'Aap kaunsi service book karna chahte hain? (General Dental Consultation, Teeth Cleaning & Polishing, Root Canal Assessment, ya Digital Dental X-Ray)',
            promptMr:
              'तुम्हाला कोणती सेवा बुक करायची आहे? (General Dental Consultation, Teeth Cleaning & Polishing, Root Canal Assessment, किंवा Digital Dental X-Ray)',
          },
          {
            key: 'preferred_date',
            label: 'Preferred Date',
            type: 'date',
            required: true,
            placeholder: 'e.g., Tomorrow or 30 Nov',
            options: [],
            promptEn: 'Which date works best for your visit? (e.g., Tomorrow, Monday, or a specific date)',
            promptHi: 'आप किस तारीख को आना पसंद करेंगे? (जैसे कल, सोमवार या कोई तारीख)',
            promptHinglish: 'Kis date ko visit karna convenient rahega? (jaise kal, Monday, ya koi date)',
            promptMr: 'तुम्हाला कोणत्या तारखेला भेट देणे सोयीचे राहील? (उदा. उद्या, सोमवार किंवा एखादी तारीख)',
          },
          {
            key: 'preferred_slot',
            label: 'Preferred Time Slot',
            type: 'select',
            required: true,
            placeholder: 'Morning / Afternoon / Evening',
            options: ['Morning (9:30 AM - 1:00 PM)', 'Afternoon (1:00 PM - 4:30 PM)', 'Evening (4:30 PM - 8:00 PM)'],
            promptEn: 'Which time window suits you best: Morning, Afternoon, or Evening?',
            promptHi: 'आपको कौन-सा समय सुविधाजनक रहेगा: सुबह (Morning), दोपहर (Afternoon), या शाम (Evening)?',
            promptHinglish: 'Kaunsa time slot best rahega: Morning, Afternoon, ya Evening?',
            promptMr: 'तुम्हाला कोणती वेळ सोयीची राहील: सकाळ (Morning), दुपार (Afternoon), की संध्याकाळ (Evening)?',
          },
          {
            key: 'symptoms_notes',
            label: 'Symptoms or Notes',
            type: 'text',
            required: false,
            placeholder: 'Optional note about discomfort or preferences',
            options: [],
            promptEn: 'Any specific symptoms, pain, or notes you would like the doctor to know? (You can say "skip" if none.)',
            promptHi: 'क्या कोई विशेष समस्या या नोट डॉक्टर को बताना है? (यदि नहीं, तो "skip" लिखें।)',
            promptHinglish: 'Koi specific problem ya note doctor ko batana hai? (Nahi toh "skip" bol sakte hain.)',
            promptMr: 'डॉक्टरांना सांगण्यासारखी काही लक्षणे, त्रास किंवा सूचना आहेत का? (नसल्यास "skip" लिहा.)',
          },
          {
            key: 'first_visit',
            label: 'First Visit to Clinic',
            type: 'select',
            required: false,
            placeholder: 'Yes / No',
            options: ['Yes', 'No'],
            promptEn: 'Is this your first visit to Arogya Care Dental? (Yes / No, or "skip")',
            promptHi: 'क्या आरोग्य केयर डेंटल में यह आपकी पहली विज़िट है? (हाँ / नहीं, या "skip")',
            promptHinglish: 'Kya Arogya Care mein yeh aapki pehli visit hai? (Yes / No, ya "skip")',
            promptMr: 'आरोग्य केअर डेंटलला तुमची ही पहिली भेट आहे का? (होय / नाही, किंवा "skip")',
          },
        ],
      },
    ],
    escalationRules: {
      allowCustomerEscalation: true,
      triggerKeywords: [
        'human',
        'person',
        'owner',
        'staff',
        'receptionist',
        'call back',
        'callback',
        'talk to someone',
        'insaan',
        'baat karni',
        'baat karo',
        'doctor se baat',
        'madad',
        'माणूस',
        'स्टाफ',
        'बोलायचे',
        'कॉल बॅक',
      ],
      autoEscalateUrgentKeywords: [
        'severe pain',
        'bleeding',
        'emergency',
        'swelling',
        'accident',
        'broken tooth',
        'bahut dard',
        'khoon',
        'sujan',
        'urgent',
        'खूप दुखत',
        'रक्त',
        'सूज',
        'तातडीचे',
      ],
      escalateAfterHours: false,
      callbackSlaText: 'Within 15 minutes during clinic hours (Mon-Sat, 9:30 AM - 8:00 PM)',
      escalationMessageEn:
        'I have flagged this conversation for our front-desk coordinator right away. Someone from our team will call you back within 15 minutes during clinic hours.',
      escalationMessageHi:
        'मैंने आपकी बात तुरंत हमारे क्लिनिक के फ्रंट-डेस्क स्टाफ को भेज दी है। क्लिनिक के समय में 15 मिनट के भीतर हमारी टीम आपको कॉल करेगी।',
      escalationMessageHinglish:
        'Maine aapka request turant hamare clinic team ko escalate kar diya hai. Clinic hours mein 15 minute ke andar aapko callback mil jayega.',
      escalationMessageMr:
        'मी तुमची विनंती लगेच आमच्या क्लिनिकच्या फ्रंट-डेस्क स्टाफकडे पाठवली आहे. क्लिनिकच्या वेळेत १५ मिनिटांत आमची टीम तुम्हाला कॉल करेल.',
    },
    updatedAt: now,
  };
}

function migrateSeededArogyaBusinessIfNeeded(db: Database.Database): void {
  const row = db
    .prepare('SELECT config_json FROM businesses WHERE id = ?')
    .get('biz_arogya_dental') as { config_json: string } | undefined;
  if (!row) {
    return;
  }

  let saved: BusinessConfig;
  try {
    saved = JSON.parse(row.config_json) as BusinessConfig;
  } catch {
    return;
  }

  if (!Array.isArray(saved.faqs)) {
    return;
  }

  const sample = createSampleBusinessConfig();
  const sampleFaqsById = new Map(sample.faqs.map((faq) => [faq.id, faq]));
  let changed = false;

  const updatedFaqs = saved.faqs.map((faq) => {
    const sampleFaq = sampleFaqsById.get(faq.id);
    if (!sampleFaq) {
      return faq;
    }

    let faqChanged = false;
    const nextFaq = { ...faq };

    // Only fill localized answers if missing/empty; never overwrite owner-edited answers
    if (!nextFaq.answerHi?.trim() && sampleFaq.answerHi) {
      nextFaq.answerHi = sampleFaq.answerHi;
      faqChanged = true;
    }
    if (!nextFaq.answerHinglish?.trim() && sampleFaq.answerHinglish) {
      nextFaq.answerHinglish = sampleFaq.answerHinglish;
      faqChanged = true;
    }
    if (!nextFaq.answerMr?.trim() && sampleFaq.answerMr) {
      nextFaq.answerMr = sampleFaq.answerMr;
      faqChanged = true;
    }

    // Only append new non-ASCII / Devanagari keywords missing from the seeded FAQ
    const existingKeywords = Array.isArray(nextFaq.keywords) ? nextFaq.keywords : [];
    const existingSet = new Set(existingKeywords.map((k) => k.trim().toLowerCase()));
    const missingLocalizedKeywords = sampleFaq.keywords.filter(
      (kw) => /[^\x00-\x7F]/.test(kw) && !existingSet.has(kw.trim().toLowerCase())
    );
    if (missingLocalizedKeywords.length > 0) {
      nextFaq.keywords = [...existingKeywords, ...missingLocalizedKeywords];
      faqChanged = true;
    }

    if (faqChanged) {
      changed = true;
      return nextFaq;
    }
    return faq;
  });

  // Backfill promptMr on seeded request type fields if missing/empty
  let updatedRequestTypes = saved.requestTypes;
  if (Array.isArray(saved.requestTypes)) {
    const sampleReqMap = new Map(sample.requestTypes.map((rt) => [rt.id, rt]));
    updatedRequestTypes = saved.requestTypes.map((rt) => {
      const sampleRt = sampleReqMap.get(rt.id);
      if (!sampleRt) return rt;
      const sampleFieldMap = new Map(sampleRt.fields.map((f) => [f.key, f]));
      let rtChanged = false;
      const nextFields = rt.fields.map((f) => {
        const sf = sampleFieldMap.get(f.key);
        if (sf && !f.promptMr?.trim() && sf.promptMr) {
          rtChanged = true;
          return { ...f, promptMr: sf.promptMr };
        }
        return f;
      });
      if (rtChanged) {
        changed = true;
        return { ...rt, fields: nextFields };
      }
      return rt;
    });
  }

  // Backfill escalationMessageMr if missing/empty
  let updatedEscalation = saved.escalationRules;
  if (
    saved.escalationRules &&
    !saved.escalationRules.escalationMessageMr?.trim() &&
    sample.escalationRules.escalationMessageMr
  ) {
    updatedEscalation = {
      ...saved.escalationRules,
      escalationMessageMr: sample.escalationRules.escalationMessageMr,
    };
    changed = true;
  }

  // Enable Marathi ('mr') once for pre-existing seeded Arogya Dental DBs without overriding later owner choices
  let updatedLanguages: SupportedLanguage[] = Array.isArray(saved.supportedLanguages)
    ? [...saved.supportedLanguages]
    : ['en'];
  const migrationDone = db
    .prepare('SELECT id FROM app_migrations WHERE id = ?')
    .get('marathi_arogya_seed_v1');
  if (!migrationDone) {
    if (!updatedLanguages.includes('mr')) {
      updatedLanguages = [...updatedLanguages, 'mr'];
      changed = true;
    }
    db.prepare('INSERT INTO app_migrations (id, applied_at) VALUES (?, ?)').run(
      'marathi_arogya_seed_v1',
      new Date().toISOString()
    );
  }

  // Upgrade seeded Arogya mobile_number wording once if still matching old digit-count defaults
  const phoneWordingDone = db
    .prepare('SELECT id FROM app_migrations WHERE id = ?')
    .get('arogya_phone_prompt_wording_v1');
  if (!phoneWordingDone && Array.isArray(updatedRequestTypes)) {
    const sampleReqMap = new Map(sample.requestTypes.map((rt) => [rt.id, rt]));
    updatedRequestTypes = updatedRequestTypes.map((rt) => {
      const sampleRt = sampleReqMap.get(rt.id);
      if (!sampleRt) return rt;
      const samplePhoneField = sampleRt.fields.find((f) => f.key === 'mobile_number');
      if (!samplePhoneField) return rt;
      let rtChanged = false;
      const nextFields = rt.fields.map((f) => {
        if (f.key !== 'mobile_number') return f;
        const nextF = { ...f };
        if (nextF.placeholder === '10-digit mobile number') {
          nextF.placeholder = samplePhoneField.placeholder;
          rtChanged = true;
        }
        if (nextF.promptEn === 'What 10-digit mobile number should we use for confirmation updates?') {
          nextF.promptEn = samplePhoneField.promptEn;
          rtChanged = true;
        }
        if (nextF.promptHi === 'पुष्टि संदेश भेजने के लिए कृपया 10 अंकों का मोबाइल नंबर बताएं।') {
          nextF.promptHi = samplePhoneField.promptHi;
          rtChanged = true;
        }
        if (nextF.promptHinglish === 'Confirmation ke liye apna 10-digit mobile number share kar dijiye.') {
          nextF.promptHinglish = samplePhoneField.promptHinglish;
          rtChanged = true;
        }
        if (nextF.promptMr === 'पुष्टीच्या माहितीसाठी कृपया १० अंकी मोबाइल नंबर सांगा.') {
          nextF.promptMr = samplePhoneField.promptMr;
          rtChanged = true;
        }
        return nextF;
      });
      if (rtChanged) {
        changed = true;
        return { ...rt, fields: nextFields };
      }
      return rt;
    });
    db.prepare('INSERT INTO app_migrations (id, applied_at) VALUES (?, ?)').run(
      'arogya_phone_prompt_wording_v1',
      new Date().toISOString()
    );
  }

  if (!changed) {
    return;
  }

  const nextConfig: BusinessConfig = {
    ...saved,
    supportedLanguages: updatedLanguages,
    faqs: updatedFaqs,
    requestTypes: updatedRequestTypes,
    escalationRules: updatedEscalation,
  };
  db.prepare('UPDATE businesses SET config_json = ? WHERE id = ?').run(
    JSON.stringify(nextConfig),
    'biz_arogya_dental'
  );
}

function seedInitialDataIfEmpty(db: Database.Database): void {
  const row = db.prepare('SELECT COUNT(*) as count FROM businesses').get() as { count: number };
  if (row.count > 0) {
    return;
  }

  const business = createSampleBusinessConfig();
  const now = new Date();
  const t1 = new Date(now.getTime() - 1000 * 60 * 95).toISOString();
  const t2 = new Date(now.getTime() - 1000 * 60 * 48).toISOString();
  const t3 = new Date(now.getTime() - 1000 * 60 * 18).toISOString();

  db.prepare(
    `INSERT INTO businesses (id, name, config_json, is_active, created_at, updated_at)
     VALUES (?, ?, ?, 1, ?, ?)`
  ).run(business.id, business.name, JSON.stringify(business), business.updatedAt, business.updatedAt);

  const sampleRequests: Array<{
    req: ServiceRequestRecord;
    conv: ConversationSession;
  }> = [
    {
      conv: {
        id: 'conv_seed_1',
        businessId: business.id,
        language: 'hinglish',
        state: 'submitted',
        activeRequestTypeId: 'req_appointment',
        collectedData: {
          patient_name: 'Ananya Deshmukh',
          mobile_number: '9845011223',
          service_name: 'Teeth Cleaning & Polishing',
          preferred_date: 'Tomorrow',
          preferred_slot: 'Evening (4:30 PM - 8:00 PM)',
          symptoms_notes: 'Mild sensitivity near lower molar',
          first_visit: 'No',
        },
        pendingFieldKey: null,
        askedOptionalKeys: ['symptoms_notes', 'first_visit'],
        messages: [
          {
            id: 'm_s1_1',
            role: 'customer',
            content: 'Hi, mujhe kal shaam ko teeth cleaning ke liye appointment book karni hai.',
            language: 'hinglish',
            timestamp: t3,
          },
          {
            id: 'm_s1_2',
            role: 'assistant',
            content: 'Bilkul! Main aapki Teeth Cleaning & Polishing appointment book karne mein madad kar sakti hoon. Patient ka poora naam bata dijiye please.',
            language: 'hinglish',
            timestamp: t3,
          },
          {
            id: 'm_s1_3',
            role: 'customer',
            content: 'Ananya Deshmukh, number 9845011223. Mild sensitivity hai neeche wale daant mein.',
            language: 'hinglish',
            timestamp: t3,
          },
          {
            id: 'm_s1_4',
            role: 'assistant',
            content: 'Details confirm karne ke liye ready hain: Ananya Deshmukh · 9845011223 · Teeth Cleaning & Polishing · Tomorrow · Evening (4:30 PM - 8:00 PM). Kya main request submit kar doon?',
            language: 'hinglish',
            timestamp: t3,
          },
          {
            id: 'm_s1_5',
            role: 'customer',
            content: 'Haan, confirm kar do.',
            language: 'hinglish',
            timestamp: t3,
          },
        ],
        linkedRequestId: 'REQ-1042',
        createdAt: t3,
        updatedAt: t3,
      },
      req: {
        id: 'REQ-1042',
        businessId: business.id,
        conversationId: 'conv_seed_1',
        requestTypeId: 'req_appointment',
        requestTypeName: 'Appointment Booking',
        customerName: 'Ananya Deshmukh',
        customerPhone: '9845011223',
        language: 'hinglish',
        status: 'pending',
        escalationReason: null,
        ownerNote: null,
        fields: {
          patient_name: 'Ananya Deshmukh',
          mobile_number: '9845011223',
          service_name: 'Teeth Cleaning & Polishing',
          preferred_date: 'Tomorrow',
          preferred_slot: 'Evening (4:30 PM - 8:00 PM)',
          symptoms_notes: 'Mild sensitivity near lower molar',
          first_visit: 'No',
        },
        transcript: [
          {
            id: 'm_s1_1',
            role: 'customer',
            content: 'Hi, mujhe kal shaam ko teeth cleaning ke liye appointment book karni hai.',
            language: 'hinglish',
            timestamp: t3,
          },
          {
            id: 'm_s1_2',
            role: 'assistant',
            content: 'Bilkul! Main aapki Teeth Cleaning & Polishing appointment book karne mein madad kar sakti hoon. Patient ka poora naam bata dijiye please.',
            language: 'hinglish',
            timestamp: t3,
          },
          {
            id: 'm_s1_3',
            role: 'customer',
            content: 'Ananya Deshmukh, number 9845011223. Mild sensitivity hai neeche wale daant mein.',
            language: 'hinglish',
            timestamp: t3,
          },
          {
            id: 'm_s1_4',
            role: 'assistant',
            content: 'Details confirm karne ke liye ready hain: Ananya Deshmukh · 9845011223 · Teeth Cleaning & Polishing · Tomorrow · Evening (4:30 PM - 8:00 PM). Kya main request submit kar doon?',
            language: 'hinglish',
            timestamp: t3,
          },
          {
            id: 'm_s1_5',
            role: 'customer',
            content: 'Haan, confirm kar do.',
            language: 'hinglish',
            timestamp: t3,
          },
        ],
        timeline: [
          {
            id: 'tl_1',
            action: 'submitted',
            note: 'Customer confirmed appointment request in Hinglish.',
            actor: 'customer',
            timestamp: t3,
          },
        ],
        createdAt: t3,
        updatedAt: t3,
      },
    },
    {
      conv: {
        id: 'conv_seed_2',
        businessId: business.id,
        language: 'hi',
        state: 'escalated',
        activeRequestTypeId: null,
        collectedData: {
          patient_name: 'Rajesh Sharma',
          mobile_number: '9900123456',
          symptoms_notes: 'सुबह से दाँत में तेज़ दर्द और हल्की सूजन है',
        },
        pendingFieldKey: null,
        askedOptionalKeys: [],
        messages: [
          {
            id: 'm_s2_1',
            role: 'customer',
            content: 'नमस्ते, सुबह से मेरे दाँत में बहुत दर्द और सूजन है। क्या डॉक्टर से अभी बात हो सकती है?',
            language: 'hi',
            timestamp: t2,
          },
          {
            id: 'm_s2_2',
            role: 'assistant',
            content: 'मैंने आपकी बात तुरंत हमारे क्लिनिक के फ्रंट-डेस्क स्टाफ को भेज दी है। क्लिनिक के समय में 15 मिनट के भीतर हमारी टीम आपको कॉल करेगी।',
            language: 'hi',
            timestamp: t2,
          },
        ],
        linkedRequestId: 'REQ-1041',
        createdAt: t2,
        updatedAt: t2,
      },
      req: {
        id: 'REQ-1041',
        businessId: business.id,
        conversationId: 'conv_seed_2',
        requestTypeId: 'human_escalation',
        requestTypeName: 'Urgent Human Callback',
        customerName: 'Rajesh Sharma',
        customerPhone: '9900123456',
        language: 'hi',
        status: 'escalated',
        escalationReason: 'Urgent keyword detected: दर्द / सूजन (severe pain & swelling)',
        ownerNote: 'Priority dental pain callback requested.',
        fields: {
          patient_name: 'Rajesh Sharma',
          mobile_number: '9900123456',
          symptoms_notes: 'सुबह से दाँत में तेज़ दर्द और हल्की सूजन है',
        },
        transcript: [
          {
            id: 'm_s2_1',
            role: 'customer',
            content: 'नमस्ते, सुबह से मेरे दाँत में बहुत दर्द और सूजन है। क्या डॉक्टर से अभी बात हो सकती है?',
            language: 'hi',
            timestamp: t2,
          },
          {
            id: 'm_s2_2',
            role: 'assistant',
            content: 'मैंने आपकी बात तुरंत हमारे क्लिनिक के फ्रंट-डेस्क स्टाफ को भेज दी है। क्लिनिक के समय में 15 मिनट के भीतर हमारी टीम आपको कॉल करेगी।',
            language: 'hi',
            timestamp: t2,
          },
        ],
        timeline: [
          {
            id: 'tl_2',
            action: 'escalated',
            note: 'Auto-escalated due to urgent pain/swelling keywords.',
            actor: 'assistant',
            timestamp: t2,
          },
        ],
        createdAt: t2,
        updatedAt: t2,
      },
    },
    {
      conv: {
        id: 'conv_seed_3',
        businessId: business.id,
        language: 'en',
        state: 'submitted',
        activeRequestTypeId: 'req_appointment',
        collectedData: {
          patient_name: 'Karthik Nair',
          mobile_number: '9880445566',
          service_name: 'General Dental Consultation',
          preferred_date: 'Saturday',
          preferred_slot: 'Morning (9:30 AM - 1:00 PM)',
          first_visit: 'Yes',
        },
        pendingFieldKey: null,
        askedOptionalKeys: ['symptoms_notes', 'first_visit'],
        messages: [
          {
            id: 'm_s3_1',
            role: 'customer',
            content: 'Hello, I would like to book a general dental consultation for Saturday morning.',
            language: 'en',
            timestamp: t1,
          },
          {
            id: 'm_s3_2',
            role: 'assistant',
            content: 'I can help you schedule a General Dental Consultation for Saturday morning. Could you please share the patient’s full name?',
            language: 'en',
            timestamp: t1,
          },
          {
            id: 'm_s3_3',
            role: 'customer',
            content: 'Karthik Nair, 9880445566. Yes, this is my first visit.',
            language: 'en',
            timestamp: t1,
          },
        ],
        linkedRequestId: 'REQ-1040',
        createdAt: t1,
        updatedAt: t1,
      },
      req: {
        id: 'REQ-1040',
        businessId: business.id,
        conversationId: 'conv_seed_3',
        requestTypeId: 'req_appointment',
        requestTypeName: 'Appointment Booking',
        customerName: 'Karthik Nair',
        customerPhone: '9880445566',
        language: 'en',
        status: 'approved',
        escalationReason: null,
        ownerNote: 'Confirmed for 10:30 AM slot with Dr. Meera.',
        fields: {
          patient_name: 'Karthik Nair',
          mobile_number: '9880445566',
          service_name: 'General Dental Consultation',
          preferred_date: 'Saturday',
          preferred_slot: 'Morning (9:30 AM - 1:00 PM)',
          first_visit: 'Yes',
        },
        transcript: [
          {
            id: 'm_s3_1',
            role: 'customer',
            content: 'Hello, I would like to book a general dental consultation for Saturday morning.',
            language: 'en',
            timestamp: t1,
          },
          {
            id: 'm_s3_2',
            role: 'assistant',
            content: 'I can help you schedule a General Dental Consultation for Saturday morning. Could you please share the patient’s full name?',
            language: 'en',
            timestamp: t1,
          },
          {
            id: 'm_s3_3',
            role: 'customer',
            content: 'Karthik Nair, 9880445566. Yes, this is my first visit.',
            language: 'en',
            timestamp: t1,
          },
        ],
        timeline: [
          {
            id: 'tl_3a',
            action: 'submitted',
            note: 'Request submitted via Customer Voice Desk.',
            actor: 'customer',
            timestamp: t1,
          },
          {
            id: 'tl_3b',
            action: 'approved',
            note: 'Confirmed for 10:30 AM slot with Dr. Meera.',
            actor: 'owner',
            timestamp: t1,
          },
        ],
        createdAt: t1,
        updatedAt: t1,
      },
    },
  ];

  const insertConv = db.prepare(
    `INSERT INTO conversations (
      id, business_id, language, state, active_request_type_id,
      collected_data_json, pending_field_key, asked_optional_keys_json,
      messages_json, linked_request_id, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  const insertReq = db.prepare(
    `INSERT INTO service_requests (
      id, business_id, conversation_id, request_type_id, request_type_name,
      customer_name, customer_phone, language, status, escalation_reason,
      owner_note, fields_json, transcript_json, timeline_json, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  for (const item of sampleRequests) {
    const c = item.conv;
    insertConv.run(
      c.id,
      c.businessId,
      c.language,
      c.state,
      c.activeRequestTypeId,
      JSON.stringify(c.collectedData),
      c.pendingFieldKey,
      JSON.stringify(c.askedOptionalKeys),
      JSON.stringify(c.messages),
      c.linkedRequestId,
      c.createdAt,
      c.updatedAt
    );

    const r = item.req;
    insertReq.run(
      r.id,
      r.businessId,
      r.conversationId,
      r.requestTypeId,
      r.requestTypeName,
      r.customerName,
      r.customerPhone,
      r.language,
      r.status,
      r.escalationReason,
      r.ownerNote,
      JSON.stringify(r.fields),
      JSON.stringify(r.transcript),
      JSON.stringify(r.timeline),
      r.createdAt,
      r.updatedAt
    );
  }
}

export function getActiveBusiness(): BusinessConfig {
  const db = getDb();
  const row = db
    .prepare('SELECT config_json FROM businesses WHERE is_active = 1 ORDER BY updated_at DESC LIMIT 1')
    .get() as { config_json: string } | undefined;

  if (!row) {
    const sample = createSampleBusinessConfig();
    db.prepare(
      `INSERT INTO businesses (id, name, config_json, is_active, created_at, updated_at)
       VALUES (?, ?, ?, 1, ?, ?)`
    ).run(sample.id, sample.name, JSON.stringify(sample), sample.updatedAt, sample.updatedAt);
    return sample;
  }
  return JSON.parse(row.config_json) as BusinessConfig;
}

export function getBusinessById(id: string): BusinessConfig | null {
  const db = getDb();
  const row = db
    .prepare('SELECT config_json FROM businesses WHERE id = ?')
    .get(id) as { config_json: string } | undefined;
  if (!row) {
    return null;
  }
  return JSON.parse(row.config_json) as BusinessConfig;
}

export function listBusinesses(): BusinessConfig[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT config_json FROM businesses ORDER BY is_active DESC, updated_at DESC')
    .all() as Array<{ config_json: string }>;
  return rows.map((r) => JSON.parse(r.config_json) as BusinessConfig);
}

export function saveBusinessConfig(config: BusinessConfig): BusinessConfig {
  const db = getDb();
  const now = new Date().toISOString();
  const updated: BusinessConfig = { ...config, updatedAt: now };

  const existing = db.prepare('SELECT id FROM businesses WHERE id = ?').get(updated.id);
  if (existing) {
    db.prepare(
      `UPDATE businesses SET name = ?, config_json = ?, updated_at = ? WHERE id = ?`
    ).run(updated.name, JSON.stringify(updated), now, updated.id);
  } else {
    db.prepare('UPDATE businesses SET is_active = 0').run();
    db.prepare(
      `INSERT INTO businesses (id, name, config_json, is_active, created_at, updated_at)
       VALUES (?, ?, ?, 1, ?, ?)`
    ).run(updated.id, updated.name, JSON.stringify(updated), now, now);
  }
  return updated;
}

export function setActiveBusiness(businessId: string): BusinessConfig | null {
  const db = getDb();
  const existing = db.prepare('SELECT config_json FROM businesses WHERE id = ?').get(businessId) as
    | { config_json: string }
    | undefined;
  if (!existing) {
    return null;
  }
  db.prepare('UPDATE businesses SET is_active = 0').run();
  db.prepare('UPDATE businesses SET is_active = 1 WHERE id = ?').run(businessId);
  return JSON.parse(existing.config_json) as BusinessConfig;
}

export function getConversationById(id: string): ConversationSession | null {
  const db = getDb();
  const row = db.prepare('SELECT * FROM conversations WHERE id = ?').get(id) as
    | Record<string, string | null>
    | undefined;
  if (!row) {
    return null;
  }
  return mapConversationRow(row);
}

export function saveConversation(session: ConversationSession): ConversationSession {
  const db = getDb();
  const now = new Date().toISOString();
  const updated: ConversationSession = { ...session, updatedAt: now };

  const existing = db.prepare('SELECT id FROM conversations WHERE id = ?').get(updated.id);
  if (existing) {
    db.prepare(
      `UPDATE conversations SET
        language = ?,
        state = ?,
        active_request_type_id = ?,
        collected_data_json = ?,
        field_states_json = ?,
        pending_field_key = ?,
        pending_address_detail_key = ?,
        asked_optional_keys_json = ?,
        messages_json = ?,
        linked_request_id = ?,
        updated_at = ?
       WHERE id = ?`
    ).run(
      updated.language,
      updated.state,
      updated.activeRequestTypeId,
      JSON.stringify(updated.collectedData),
      JSON.stringify(updated.fieldStates || {}),
      updated.pendingFieldKey,
      updated.pendingAddressDetailKey || null,
      JSON.stringify(updated.askedOptionalKeys),
      JSON.stringify(updated.messages),
      updated.linkedRequestId,
      now,
      updated.id
    );
  } else {
    db.prepare(
      `INSERT INTO conversations (
        id, business_id, language, state, active_request_type_id,
        collected_data_json, field_states_json, pending_field_key, pending_address_detail_key,
        asked_optional_keys_json, messages_json, linked_request_id, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      updated.id,
      updated.businessId,
      updated.language,
      updated.state,
      updated.activeRequestTypeId,
      JSON.stringify(updated.collectedData),
      JSON.stringify(updated.fieldStates || {}),
      updated.pendingFieldKey,
      updated.pendingAddressDetailKey || null,
      JSON.stringify(updated.askedOptionalKeys),
      JSON.stringify(updated.messages),
      updated.linkedRequestId,
      updated.createdAt,
      now
    );
  }
  return updated;
}

export function listServiceRequests(businessId: string): ServiceRequestRecord[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM service_requests WHERE business_id = ? ORDER BY updated_at DESC')
    .all(businessId) as Array<Record<string, string | null>>;
  return rows.map(mapRequestRow);
}

export function getServiceRequestById(id: string): ServiceRequestRecord | null {
  const db = getDb();
  const row = db.prepare('SELECT * FROM service_requests WHERE id = ?').get(id) as
    | Record<string, string | null>
    | undefined;
  if (!row) {
    return null;
  }
  return mapRequestRow(row);
}

export function saveServiceRequest(req: ServiceRequestRecord): ServiceRequestRecord {
  const db = getDb();
  const now = new Date().toISOString();
  const updated: ServiceRequestRecord = { ...req, updatedAt: now };

  const existing = db.prepare('SELECT id FROM service_requests WHERE id = ?').get(updated.id);
  if (existing) {
    db.prepare(
      `UPDATE service_requests SET
        customer_name = ?,
        customer_phone = ?,
        status = ?,
        escalation_reason = ?,
        owner_note = ?,
        fields_json = ?,
        transcript_json = ?,
        timeline_json = ?,
        updated_at = ?
       WHERE id = ?`
    ).run(
      updated.customerName,
      updated.customerPhone,
      updated.status,
      updated.escalationReason,
      updated.ownerNote,
      JSON.stringify(updated.fields),
      JSON.stringify(updated.transcript),
      JSON.stringify(updated.timeline),
      now,
      updated.id
    );
  } else {
    db.prepare(
      `INSERT INTO service_requests (
        id, business_id, conversation_id, request_type_id, request_type_name,
        customer_name, customer_phone, language, status, escalation_reason,
        owner_note, fields_json, transcript_json, timeline_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      updated.id,
      updated.businessId,
      updated.conversationId,
      updated.requestTypeId,
      updated.requestTypeName,
      updated.customerName,
      updated.customerPhone,
      updated.language,
      updated.status,
      updated.escalationReason,
      updated.ownerNote,
      JSON.stringify(updated.fields),
      JSON.stringify(updated.transcript),
      JSON.stringify(updated.timeline),
      updated.createdAt,
      now
    );
  }
  return updated;
}

export function generateRequestId(): string {
  const db = getDb();
  const rows = db.prepare('SELECT id FROM service_requests').all() as Array<{ id: string }>;
  const existingIds = new Set<string>();
  let maxNum = 1040;

  for (const row of rows) {
    existingIds.add(row.id);
    const match = /^REQ-(\d+)$/i.exec(row.id.trim());
    if (match) {
      const parsed = Number.parseInt(match[1], 10);
      if (Number.isFinite(parsed) && parsed > maxNum) {
        maxNum = parsed;
      }
    }
  }

  let candidateNum = maxNum + 1;
  while (existingIds.has(`REQ-${candidateNum}`)) {
    candidateNum += 1;
  }
  return `REQ-${candidateNum}`;
}

function mapConversationRow(row: Record<string, string | null>): ConversationSession {
  return {
    id: String(row.id),
    businessId: String(row.business_id),
    language: (row.language as ConversationSession['language']) || 'en',
    state: (row.state as ConversationSession['state']) || 'idle',
    activeRequestTypeId: row.active_request_type_id || null,
    collectedData: JSON.parse(row.collected_data_json || '{}'),
    fieldStates: JSON.parse(row.field_states_json || '{}'),
    pendingFieldKey: row.pending_field_key || null,
    pendingAddressDetailKey: row.pending_address_detail_key || null,
    askedOptionalKeys: JSON.parse(row.asked_optional_keys_json || '[]'),
    messages: JSON.parse(row.messages_json || '[]'),
    linkedRequestId: row.linked_request_id || null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapRequestRow(row: Record<string, string | null>): ServiceRequestRecord {
  return {
    id: String(row.id),
    businessId: String(row.business_id),
    conversationId: String(row.conversation_id),
    requestTypeId: String(row.request_type_id),
    requestTypeName: String(row.request_type_name),
    customerName: String(row.customer_name),
    customerPhone: String(row.customer_phone),
    language: (row.language as ServiceRequestRecord['language']) || 'en',
    status: (row.status as ServiceRequestRecord['status']) || 'pending',
    escalationReason: row.escalation_reason || null,
    ownerNote: row.owner_note || null,
    fields: JSON.parse(row.fields_json || '{}'),
    transcript: JSON.parse(row.transcript_json || '[]'),
    timeline: JSON.parse(row.timeline_json || '[]'),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

// ============================================================================
// TEMPORARY VOICE-SETUP & DEMO WORKSPACES (ISOLATED FROM PERMANENT TABLES)
// ============================================================================

function markTokenExpiredInMemory(token: string): void {
  if (recentlyExpiredTokens.size >= 500) {
    const oldest = recentlyExpiredTokens.values().next().value;
    if (oldest) recentlyExpiredTokens.delete(oldest);
  }
  recentlyExpiredTokens.add(token);
}

export function isRecentlyExpiredDemoToken(token: string): boolean {
  return recentlyExpiredTokens.has(token);
}

export function generateDemoToken(): string {
  return crypto.randomBytes(24).toString('base64url');
}

export function generateDemoCustomerKey(): string {
  return crypto.randomBytes(18).toString('base64url');
}

export function createBlankDemoBusinessDraft(
  businessId: string,
  setupLanguage: SupportedLanguage = 'en'
): BusinessConfig {
  return {
    id: businessId,
    name: '',
    category: '',
    tagline: '',
    description: '',
    address: '',
    phone: '',
    supportedLanguages: [
      setupLanguage,
      ...(['en', 'hi', 'hinglish', 'mr'] as SupportedLanguage[]).filter((l) => l !== setupLanguage),
    ],
    operatingHours: [],
    services: [],
    faqs: [],
    requestTypes: [],
    escalationRules: {
      allowCustomerEscalation: true,
      triggerKeywords: ['human', 'staff', 'owner', 'callback', 'बात करनी', 'मदद', 'माणूस', 'कॉलबॅक'],
      autoEscalateUrgentKeywords: ['urgent', 'emergency', 'तातडीचे'],
      escalateAfterHours: false,
      callbackSlaText: 'Within 30 minutes during business hours',
      escalationMessageEn: 'Our team has been notified and will contact you shortly.',
      escalationMessageHi: 'हमारी टीम को सूचित कर दिया गया है और वे शीघ्र ही आपसे संपर्क करेंगे।',
      escalationMessageHinglish: 'Hamari team ko notify kar diya gaya hai, aapko jaldi callback milega.',
      escalationMessageMr: 'आमच्या टीमला कळवण्यात आले आहे आणि ते लवकरच तुमच्याशी संपर्क साधतील.',
    },
    updatedAt: new Date().toISOString(),
  };
}

function parsePendingSuggestions(raw: string | null | undefined): DemoWorkspace['pendingSuggestions'] {
  if (!raw) return { faqs: [], fields: [] };
  try {
    const parsed = JSON.parse(raw) as Partial<DemoWorkspace['pendingSuggestions']>;
    return {
      faqs: Array.isArray(parsed?.faqs) ? parsed.faqs : [],
      fields: Array.isArray(parsed?.fields) ? parsed.fields : [],
    };
  } catch {
    return { faqs: [], fields: [] };
  }
}

function mapDemoWorkspaceRow(row: Record<string, string | null>): DemoWorkspace {
  return {
    id: String(row.id),
    token: String(row.token),
    status: (row.status as DemoWorkspace['status']) || 'draft',
    origin: (row.origin as DemoWorkspace['origin']) || null,
    setupLanguage: (row.setup_language as SupportedLanguage) || 'en',
    draftBusiness: JSON.parse(String(row.draft_business_json || '{}')),
    setupMessages: JSON.parse(row.setup_messages_json || '[]'),
    missingFields: JSON.parse(row.missing_fields_json || '[]'),
    pendingSuggestions: parsePendingSuggestions(row.pending_suggestions_json),
    confirmedBusiness: row.confirmed_business_json
      ? (JSON.parse(row.confirmed_business_json) as BusinessConfig)
      : null,
    activeConversationId: row.active_conversation_id || null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    endedAt: row.ended_at || null,
    expiresAt: row.expires_at || null,
    lastActivityAt: String(row.last_activity_at),
  };
}

export function createDemoWorkspace(
  workspace: DemoWorkspace,
  customerKey: string = generateDemoCustomerKey()
): DemoWorkspace {
  const db = getDb();
  const normalizedSuggestions = workspace.pendingSuggestions || { faqs: [], fields: [] };
  db.prepare(
    `INSERT INTO demo_workspaces (
      id, token, customer_key, status, origin, setup_language,
      draft_business_json, setup_messages_json, missing_fields_json,
      pending_suggestions_json, confirmed_business_json, active_conversation_id,
      created_at, updated_at, ended_at, expires_at, last_activity_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    workspace.id,
    workspace.token,
    customerKey,
    workspace.status,
    workspace.origin,
    workspace.setupLanguage,
    JSON.stringify(workspace.draftBusiness),
    JSON.stringify(workspace.setupMessages),
    JSON.stringify(workspace.missingFields),
    JSON.stringify(normalizedSuggestions),
    workspace.confirmedBusiness ? JSON.stringify(workspace.confirmedBusiness) : null,
    workspace.activeConversationId,
    workspace.createdAt,
    workspace.updatedAt,
    workspace.endedAt,
    workspace.expiresAt,
    workspace.lastActivityAt
  );
  return {
    ...workspace,
    pendingSuggestions: normalizedSuggestions,
  };
}

export function getDemoCustomerKey(workspaceId: string): string {
  const db = getDb();
  const row = db
    .prepare('SELECT customer_key FROM demo_workspaces WHERE id = ?')
    .get(workspaceId) as { customer_key?: string } | undefined;
  if (!row) return '';
  if (row.customer_key && row.customer_key.trim()) {
    return row.customer_key.trim();
  }
  const generated = generateDemoCustomerKey();
  db.prepare('UPDATE demo_workspaces SET customer_key = ? WHERE id = ?').run(generated, workspaceId);
  return generated;
}

export function verifyDemoCustomerKey(workspaceId: string, providedKey: string | undefined | null): boolean {
  if (!providedKey || typeof providedKey !== 'string') return false;
  const trimmedProvided = providedKey.trim();
  if (!trimmedProvided) return false;
  const expected = getDemoCustomerKey(workspaceId);
  if (!expected) return false;
  const expectedBuf = Buffer.from(expected, 'utf8');
  const providedBuf = Buffer.from(trimmedProvided, 'utf8');
  if (expectedBuf.length !== providedBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

export function saveDemoWorkspace(workspace: DemoWorkspace): DemoWorkspace {
  const db = getDb();
  const now = new Date().toISOString();
  const updated: DemoWorkspace = {
    ...workspace,
    pendingSuggestions: workspace.pendingSuggestions || { faqs: [], fields: [] },
    updatedAt: now,
    lastActivityAt: now,
  };
  db.prepare(
    `UPDATE demo_workspaces SET
      status = ?,
      origin = ?,
      setup_language = ?,
      draft_business_json = ?,
      setup_messages_json = ?,
      missing_fields_json = ?,
      pending_suggestions_json = ?,
      confirmed_business_json = ?,
      active_conversation_id = ?,
      updated_at = ?,
      ended_at = ?,
      expires_at = ?,
      last_activity_at = ?
     WHERE id = ?`
  ).run(
    updated.status,
    updated.origin,
    updated.setupLanguage,
    JSON.stringify(updated.draftBusiness),
    JSON.stringify(updated.setupMessages),
    JSON.stringify(updated.missingFields),
    JSON.stringify(updated.pendingSuggestions),
    updated.confirmedBusiness ? JSON.stringify(updated.confirmedBusiness) : null,
    updated.activeConversationId,
    updated.updatedAt,
    updated.endedAt,
    updated.expiresAt,
    updated.lastActivityAt,
    updated.id
  );
  return updated;
}

export function cleanupExpiredDemoWorkspaces(
  now: Date = new Date(),
  explicitDb?: Database.Database
): { deletedCount: number; deletedTokens: string[] } {
  const db = explicitDb ?? getDb();
  const nowIso = now.toISOString();
  const draftCutoffIso = new Date(now.getTime() - ABANDONED_DRAFT_TTL_MS).toISOString();

  const expiredRows = db
    .prepare(
      `SELECT id, token FROM demo_workspaces
       WHERE (status = 'ended' AND expires_at IS NOT NULL AND expires_at <= ?)
          OR (status IN ('draft', 'confirmed') AND last_activity_at <= ?)`
    )
    .all(nowIso, draftCutoffIso) as Array<{ id: string; token: string }>;

  if (expiredRows.length === 0) {
    return { deletedCount: 0, deletedTokens: [] };
  }

  const deleteTx = db.transaction((rows: Array<{ id: string; token: string }>) => {
    const delReq = db.prepare('DELETE FROM demo_requests WHERE workspace_id = ?');
    const delConv = db.prepare('DELETE FROM demo_conversations WHERE workspace_id = ?');
    const delWs = db.prepare('DELETE FROM demo_workspaces WHERE id = ?');
    for (const r of rows) {
      delReq.run(r.id);
      delConv.run(r.id);
      delWs.run(r.id);
      markTokenExpiredInMemory(r.token);
    }
  });

  deleteTx(expiredRows);
  return {
    deletedCount: expiredRows.length,
    deletedTokens: expiredRows.map((r) => r.token),
  };
}

export function getDemoWorkspaceByToken(
  token: string,
  now: Date = new Date()
): { workspace: DemoWorkspace | null; expired: boolean } {
  const trimmed = token.trim();
  if (!trimmed) {
    return { workspace: null, expired: false };
  }
  const db = getDb();
  cleanupExpiredDemoWorkspaces(now, db);

  const row = db
    .prepare('SELECT * FROM demo_workspaces WHERE token = ?')
    .get(trimmed) as Record<string, string | null> | undefined;

  if (!row) {
    return { workspace: null, expired: isRecentlyExpiredDemoToken(trimmed) };
  }

  const ws = mapDemoWorkspaceRow(row);
  if (ws.status === 'ended' && ws.expiresAt && ws.expiresAt <= now.toISOString()) {
    cleanupExpiredDemoWorkspaces(now, db);
    return { workspace: null, expired: true };
  }
  return { workspace: ws, expired: false };
}

export function endDemoWorkspace(
  token: string,
  now: Date = new Date()
): { workspace: DemoWorkspace | null; expired: boolean } {
  const { workspace, expired } = getDemoWorkspaceByToken(token, now);
  if (!workspace) {
    return { workspace: null, expired };
  }
  if (workspace.status === 'ended') {
    return { workspace, expired: false };
  }

  const endedAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + DEMO_END_RETENTION_MS).toISOString();
  const db = getDb();
  db.prepare(
    `UPDATE demo_workspaces
     SET status = 'ended', ended_at = ?, expires_at = ?, updated_at = ?, last_activity_at = ?
     WHERE id = ?`
  ).run(endedAt, expiresAt, endedAt, endedAt, workspace.id);

  return {
    workspace: {
      ...workspace,
      status: 'ended',
      endedAt,
      expiresAt,
      updatedAt: endedAt,
      lastActivityAt: endedAt,
    },
    expired: false,
  };
}

export function startDemoCleanupTimer(
  onCleanup?: (deletedTokens: string[]) => void,
  intervalMs = 5000
): void {
  if (demoCleanupTimer) {
    return;
  }
  demoCleanupTimer = setInterval(() => {
    try {
      const res = cleanupExpiredDemoWorkspaces(new Date());
      if (res.deletedTokens.length > 0 && onCleanup) {
        onCleanup(res.deletedTokens);
      }
    } catch {
      // Ignore transient cleanup errors when DB is closing
    }
  }, intervalMs);
  if (typeof demoCleanupTimer.unref === 'function') {
    demoCleanupTimer.unref();
  }
}

export function getDemoConversationById(
  workspaceId: string,
  conversationId: string
): ConversationSession | null {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM demo_conversations WHERE workspace_id = ? AND id = ?')
    .get(workspaceId, conversationId) as Record<string, string | null> | undefined;
  return row ? mapConversationRow(row) : null;
}

export function getLatestDemoConversation(workspaceId: string): ConversationSession | null {
  const db = getDb();
  const row = db
    .prepare(
      'SELECT * FROM demo_conversations WHERE workspace_id = ? ORDER BY updated_at DESC LIMIT 1'
    )
    .get(workspaceId) as Record<string, string | null> | undefined;
  return row ? mapConversationRow(row) : null;
}

export function saveDemoConversation(
  workspaceId: string,
  session: ConversationSession
): ConversationSession {
  const db = getDb();
  const now = new Date().toISOString();
  const updated: ConversationSession = { ...session, updatedAt: now };

  const existing = db
    .prepare('SELECT id FROM demo_conversations WHERE workspace_id = ? AND id = ?')
    .get(workspaceId, updated.id);
  if (existing) {
    db.prepare(
      `UPDATE demo_conversations SET
        language = ?,
        state = ?,
        active_request_type_id = ?,
        collected_data_json = ?,
        field_states_json = ?,
        pending_field_key = ?,
        pending_address_detail_key = ?,
        asked_optional_keys_json = ?,
        messages_json = ?,
        linked_request_id = ?,
        updated_at = ?
       WHERE workspace_id = ? AND id = ?`
    ).run(
      updated.language,
      updated.state,
      updated.activeRequestTypeId,
      JSON.stringify(updated.collectedData),
      JSON.stringify(updated.fieldStates || {}),
      updated.pendingFieldKey,
      updated.pendingAddressDetailKey || null,
      JSON.stringify(updated.askedOptionalKeys),
      JSON.stringify(updated.messages),
      updated.linkedRequestId,
      now,
      workspaceId,
      updated.id
    );
  } else {
    db.prepare(
      `INSERT INTO demo_conversations (
        id, workspace_id, business_id, language, state, active_request_type_id,
        collected_data_json, field_states_json, pending_field_key, pending_address_detail_key,
        asked_optional_keys_json, messages_json, linked_request_id, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      updated.id,
      workspaceId,
      updated.businessId,
      updated.language,
      updated.state,
      updated.activeRequestTypeId,
      JSON.stringify(updated.collectedData),
      JSON.stringify(updated.fieldStates || {}),
      updated.pendingFieldKey,
      updated.pendingAddressDetailKey || null,
      JSON.stringify(updated.askedOptionalKeys),
      JSON.stringify(updated.messages),
      updated.linkedRequestId,
      updated.createdAt,
      now
    );
  }

  db.prepare('UPDATE demo_workspaces SET active_conversation_id = ?, last_activity_at = ?, updated_at = ? WHERE id = ?').run(
    updated.id,
    now,
    now,
    workspaceId
  );

  return updated;
}

export function listDemoServiceRequests(workspaceId: string): ServiceRequestRecord[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM demo_requests WHERE workspace_id = ? ORDER BY updated_at DESC')
    .all(workspaceId) as Array<Record<string, string | null>>;
  return rows.map(mapRequestRow);
}

export function getDemoServiceRequestById(
  workspaceId: string,
  reqId: string
): ServiceRequestRecord | null {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM demo_requests WHERE workspace_id = ? AND id = ?')
    .get(workspaceId, reqId) as Record<string, string | null> | undefined;
  return row ? mapRequestRow(row) : null;
}

export function saveDemoServiceRequest(
  workspaceId: string,
  req: ServiceRequestRecord
): ServiceRequestRecord {
  const db = getDb();
  const now = new Date().toISOString();
  const updated: ServiceRequestRecord = { ...req, updatedAt: now };

  const existing = db
    .prepare('SELECT id FROM demo_requests WHERE workspace_id = ? AND id = ?')
    .get(workspaceId, updated.id);
  if (existing) {
    db.prepare(
      `UPDATE demo_requests SET
        customer_name = ?,
        customer_phone = ?,
        status = ?,
        escalation_reason = ?,
        owner_note = ?,
        fields_json = ?,
        transcript_json = ?,
        timeline_json = ?,
        updated_at = ?
       WHERE workspace_id = ? AND id = ?`
    ).run(
      updated.customerName,
      updated.customerPhone,
      updated.status,
      updated.escalationReason,
      updated.ownerNote,
      JSON.stringify(updated.fields),
      JSON.stringify(updated.transcript),
      JSON.stringify(updated.timeline),
      now,
      workspaceId,
      updated.id
    );
  } else {
    db.prepare(
      `INSERT INTO demo_requests (
        id, workspace_id, business_id, conversation_id, request_type_id, request_type_name,
        customer_name, customer_phone, language, status, escalation_reason,
        owner_note, fields_json, transcript_json, timeline_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      updated.id,
      workspaceId,
      updated.businessId,
      updated.conversationId,
      updated.requestTypeId,
      updated.requestTypeName,
      updated.customerName,
      updated.customerPhone,
      updated.language,
      updated.status,
      updated.escalationReason,
      updated.ownerNote,
      JSON.stringify(updated.fields),
      JSON.stringify(updated.transcript),
      JSON.stringify(updated.timeline),
      updated.createdAt,
      now
    );
  }
  return updated;
}

export function generateDemoRequestId(): string {
  const db = getDb();
  const rows = db.prepare('SELECT id FROM demo_requests').all() as Array<{ id: string }>;
  const existingIds = new Set(rows.map((r) => r.id));
  let maxNum = 1000;
  for (const row of rows) {
    const match = /^DEMO-(\d+)$/i.exec(row.id.trim());
    if (match) {
      const parsed = Number.parseInt(match[1], 10);
      if (Number.isFinite(parsed) && parsed > maxNum) {
        maxNum = parsed;
      }
    }
  }
  let candidateNum = maxNum + 1;
  while (existingIds.has(`DEMO-${candidateNum}`)) {
    candidateNum += 1;
  }
  return `DEMO-${candidateNum}`;
}

