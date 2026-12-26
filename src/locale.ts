export type Language = "en" | "hi" | "hinglish" | "ta";
export type Slot = "morning" | "afternoon" | "evening";

const copy = {
  en: {
    open: "Your delivery could not be completed.",
    addressOpen: "We could not locate your delivery address.",
    paymentOpen: "Cash payment was unavailable at delivery. Would you like to pay online or arrange another delivery?",
    refusedOpen: "The delivery was declined. Do you still want the parcel, or should we return it?",
    schedule: "Which date and slot work for you? Choose morning, afternoon, or evening.",
    address: "Please send your house number and street, nearby landmark, city, and six-digit PIN.",
    badDate: "Please choose today or one of the next three days, excluding Sunday.",
    badSlot: "Night delivery and exact times are unavailable. Please choose morning, afternoon, or evening.",
    badPin: "We cannot use that PIN. Please send a serviceable six-digit PIN.",
    confirm: "Please confirm:",
    change: "What would you like to change?",
    pending: "Your request is recorded. We are waiting for confirmation from the delivery system.",
    failed: "The delivery system could not apply that request. Our team can help.",
    reminder: "Do you still need help with this delivery? Reply here and we can help.",
    handoff: "I’ve passed this conversation to our delivery support team.",
    stop: "You’re opted out of delivery chat messages.",
    close: "We’ll end this chat here. You can contact delivery support if you need help.",
    policy: "I can help arrange another delivery or a return. I can’t offer a discount, refund, or free delivery.",
    redirect: "I can help with this delivery. Would you like a new slot, an address update, online payment, or a return?",
    prepaid: "Switch this parcel from cash on delivery to online payment?",
    rto: "Return this parcel to the sender?",
    booked: "Your re-attempt is booked:",
    addressSaved: "Your delivery address has been updated.",
    prepaidSaved: "Online payment is enabled. The delivery system will send the payment link.",
    rtoSaved: "The parcel has been marked for return.",
    slots: { morning: "morning", afternoon: "afternoon", evening: "evening" },
  },
  hi: {
    open: "आपकी डिलीवरी पूरी नहीं हो सकी।",
    addressOpen: "हमें आपकी डिलीवरी का पता नहीं मिला।",
    paymentOpen: "डिलीवरी के समय नकद भुगतान नहीं हो सका। क्या आप ऑनलाइन भुगतान करना चाहेंगे या दोबारा डिलीवरी चाहते हैं?",
    refusedOpen: "डिलीवरी स्वीकार नहीं हुई। क्या आपको अब भी पार्सल चाहिए, या इसे वापस भेज दें?",
    schedule: "कौन-सी तारीख और समय ठीक रहेगा? सुबह, दोपहर या शाम चुनें।",
    address: "मकान नंबर और गली, पास की पहचान, शहर और छह अंकों का पिनकोड भेजें।",
    badDate: "आज से अगले तीन दिनों में कोई तारीख चुनें। रविवार उपलब्ध नहीं है।",
    badSlot: "रात में या किसी तय समय पर डिलीवरी उपलब्ध नहीं है। कृपया सुबह, दोपहर या शाम चुनें।",
    badPin: "यह पिनकोड इस्तेमाल नहीं हो सकता। सही छह अंकों का पिनकोड भेजें।",
    confirm: "कृपया पुष्टि करें:",
    change: "आप क्या बदलना चाहेंगे?",
    pending: "आपका अनुरोध दर्ज है। हम डिलीवरी सिस्टम की पुष्टि का इंतज़ार कर रहे हैं।",
    failed: "डिलीवरी सिस्टम अनुरोध पूरा नहीं कर सका। हमारी टीम आपकी मदद कर सकती है।",
    reminder: "क्या आपको इस डिलीवरी में अभी भी मदद चाहिए? यहाँ जवाब दें।",
    handoff: "मैंने यह बातचीत डिलीवरी सहायता टीम को भेज दी है।",
    stop: "आपको अब डिलीवरी चैट के संदेश नहीं भेजे जाएँगे।",
    close: "हम यह बातचीत यहीं समाप्त कर रहे हैं। ज़रूरत हो तो डिलीवरी सहायता से संपर्क करें।",
    policy: "मैं दोबारा डिलीवरी या वापसी में मदद कर सकता हूँ। छूट, रिफंड या मुफ़्त डिलीवरी की पेशकश नहीं कर सकता।",
    redirect: "मैं इस डिलीवरी में मदद कर सकता हूँ। नया समय, पता बदलना, ऑनलाइन भुगतान या वापसी में से क्या चाहिए?",
    prepaid: "इस पार्सल के लिए नकद की जगह ऑनलाइन भुगतान करें?",
    rto: "इस पार्सल को भेजने वाले के पास वापस भेज दें?",
    booked: "दोबारा डिलीवरी तय हो गई है:",
    addressSaved: "आपका डिलीवरी पता अपडेट हो गया है।",
    prepaidSaved: "ऑनलाइन भुगतान चालू है। डिलीवरी सिस्टम भुगतान लिंक भेजेगा।",
    rtoSaved: "पार्सल वापसी के लिए दर्ज हो गया है।",
    slots: { morning: "सुबह", afternoon: "दोपहर", evening: "शाम" },
  },
  hinglish: {
    open: "Aapki delivery complete nahi ho paayi.",
    addressOpen: "Aapka delivery address nahi mil paaya.",
    paymentOpen: "Delivery ke time cash payment nahi ho paaya. Online pay karna hai ya delivery dobara chahiye?",
    refusedOpen: "Delivery accept nahi hui. Parcel ab bhi chahiye ya return kar dein?",
    schedule: "Kaunsi date aur slot theek rahega? Subah, dopahar ya shaam chun lijiye.",
    address: "House number aur street, paas ka landmark, city, aur 6-digit PIN bhej dijiye.",
    badDate: "Aaj se agle teen din ke andar date chuniye. Sunday available nahi hai.",
    badSlot: "Raat mein ya kisi exact time par delivery available nahi hai. Subah, dopahar ya shaam chuniye.",
    badPin: "Yeh PIN use nahi ho sakta. Valid 6-digit PIN bhej dijiye.",
    confirm: "Please confirm kijiye:",
    change: "Aap kya badalna chahenge?",
    pending: "Request record ho gayi hai. Delivery system se confirmation ka wait hai.",
    failed: "Delivery system request complete nahi kar paaya. Hamari team help kar sakti hai.",
    reminder: "Kya is delivery mein abhi bhi help chahiye? Yahin reply kar dijiye.",
    handoff: "Yeh chat delivery support team ko bhej di hai.",
    stop: "Aapko ab delivery chat messages nahi bheje jayenge.",
    close: "Chat yahin band kar rahe hain. Zaroorat ho toh delivery support se contact kijiye.",
    policy: "Re-attempt ya return mein help kar sakte hain. Discount, refund ya free delivery offer nahi kar sakte.",
    redirect: "Is delivery mein help kar sakte hain. Naya slot, address update, online payment ya return chahiye?",
    prepaid: "Is parcel ka cash payment online payment mein change kar dein?",
    rto: "Is parcel ko sender ke paas return kar dein?",
    booked: "Dobara delivery book ho gayi hai:",
    addressSaved: "Delivery address update ho gaya hai.",
    prepaidSaved: "Online payment enable ho gaya hai. Delivery system payment link bhejega.",
    rtoSaved: "Parcel return ke liye mark ho gaya hai.",
    slots: { morning: "subah", afternoon: "dopahar", evening: "shaam" },
  },
  ta: {
    open: "உங்கள் பார்சலை வழங்க முடியவில்லை.",
    addressOpen: "உங்கள் விநியோக முகவரியைக் கண்டுபிடிக்க முடியவில்லை.",
    paymentOpen: "விநியோகத்தின்போது ரொக்கப் பணம் செலுத்த முடியவில்லை. ஆன்லைனில் செலுத்த விரும்புகிறீர்களா அல்லது மீண்டும் விநியோகம் வேண்டுமா?",
    refusedOpen: "விநியோகம் ஏற்கப்படவில்லை. பார்சல் இன்னும் வேண்டுமா அல்லது திருப்பி அனுப்பவா?",
    schedule: "எந்தத் தேதி மற்றும் நேரம் வசதியாக இருக்கும்? காலை, மதியம் அல்லது மாலை தேர்வு செய்யுங்கள்.",
    address: "வீட்டு எண், தெரு, அருகிலுள்ள அடையாளம், நகரம் மற்றும் ஆறு இலக்க அஞ்சல் குறியீட்டை அனுப்புங்கள்.",
    badDate: "இன்று முதல் அடுத்த மூன்று நாட்களுக்குள் ஒரு தேதியைத் தேர்வு செய்யுங்கள். ஞாயிறு கிடையாது.",
    badSlot: "இரவு விநியோகமும் குறிப்பிட்ட நேரத்தில் விநியோகமும் கிடையாது. காலை, மதியம் அல்லது மாலையைத் தேர்வு செய்யுங்கள்.",
    badPin: "இந்த அஞ்சல் குறியீட்டைப் பயன்படுத்த முடியாது. சரியான ஆறு இலக்க குறியீட்டை அனுப்புங்கள்.",
    confirm: "தயவுசெய்து உறுதிப்படுத்துங்கள்:",
    change: "எதை மாற்ற விரும்புகிறீர்கள்?",
    pending: "உங்கள் கோரிக்கை பதிவானது. விநியோக அமைப்பின் உறுதிப்படுத்தலுக்காகக் காத்திருக்கிறோம்.",
    failed: "விநியோக அமைப்பால் கோரிக்கையை நிறைவேற்ற முடியவில்லை. எங்கள் குழு உதவும்.",
    reminder: "இந்த விநியோகத்திற்கு இன்னும் உதவி தேவையா? இங்கே பதிலளிக்கவும்.",
    handoff: "இந்த உரையாடலை விநியோக உதவிக் குழுவிற்கு அனுப்பியுள்ளேன்.",
    stop: "இனி உங்களுக்கு விநியோக அரட்டைச் செய்திகள் அனுப்பப்படாது.",
    close: "உரையாடலை இத்துடன் முடிக்கிறோம். தேவைப்பட்டால் விநியோக உதவியைத் தொடர்புகொள்ளுங்கள்.",
    policy: "மீண்டும் விநியோகம் அல்லது திருப்பி அனுப்ப உதவலாம். தள்ளுபடி, பணத்திருப்பம் அல்லது இலவச விநியோகம் வழங்க முடியாது.",
    redirect: "இந்த விநியோகத்திற்கு உதவ முடியும். புதிய நேரம், முகவரி மாற்றம், ஆன்லைன் பணம் அல்லது திருப்பி அனுப்புதல் வேண்டுமா?",
    prepaid: "இந்தப் பார்சலுக்கு ரொக்கத்திற்குப் பதிலாக ஆன்லைனில் பணம் செலுத்தலாமா?",
    rto: "இந்தப் பார்சலை அனுப்பியவருக்குத் திருப்பி அனுப்பலாமா?",
    booked: "மீண்டும் விநியோகம் பதிவு செய்யப்பட்டது:",
    addressSaved: "உங்கள் விநியோக முகவரி புதுப்பிக்கப்பட்டது.",
    prepaidSaved: "ஆன்லைனில் பணம் செலுத்தலாம். விநியோக அமைப்பு பணம் செலுத்தும் இணைப்பை அனுப்பும்.",
    rtoSaved: "பார்சல் திருப்பி அனுப்பப் பதிவு செய்யப்பட்டது.",
    slots: { morning: "காலை", afternoon: "மதியம்", evening: "மாலை" },
  },
};

export function messagesFor(language: Language) {
  return copy[language];
}

export function preferredLanguage(value: string | null | undefined): Language | undefined {
  if (value === "en" || value === "hi" || value === "hinglish" || value === "ta") return value;
}

export function opening(reason: string, preferred: string | null): string {
  const language = preferredLanguage(preferred);
  const text = copy[language ?? "en"];
  const message = reason === "ADDRESS_ISSUE" ? `${text.addressOpen} ${text.address}`
    : reason === "COD_NOT_READY" ? text.paymentOpen
    : reason === "CUSTOMER_REFUSED" ? text.refusedOpen
    : `${text.open} ${text.schedule}`;
  return language ? message : `${message} Reply in English, हिंदी, Hinglish, or தமிழ்.`;
}
