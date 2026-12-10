use mongodb::bson::oid::ObjectId;
use mongodb::bson::{self, Bson, DateTime as BsonDateTime, Document};
use chrono::{DateTime, SecondsFormat, Utc};
use serde_json::{Map, Value};

pub fn parse_oid(id: &str) -> Option<ObjectId> {
    ObjectId::parse_str(id.trim()).ok()
}

pub fn now_bson() -> BsonDateTime {
    BsonDateTime::now()
}

pub fn oid_or_str_values(id: &str) -> Vec<Bson> {
    let mut vals = vec![Bson::String(id.to_string())];
    if let Some(oid) = parse_oid(id) {
        vals.push(Bson::ObjectId(oid));
    }
    vals
}

pub fn oid_or_str_doc(field: &str, id: &str) -> Document {
    if let Some(oid) = parse_oid(id) {
        bson::doc! { field: { "$in": [Bson::ObjectId(oid), Bson::String(id.to_string())] } }
    } else {
        bson::doc! { field: id }
    }
}

pub fn bson_to_json(val: &Bson) -> Value {
    match val {
        Bson::Double(v) => serde_json::Number::from_f64(*v)
            .map(Value::Number)
            .unwrap_or(Value::Null),
        Bson::String(s) => Value::String(s.clone()),
        Bson::Array(arr) => Value::Array(arr.iter().map(bson_to_json).collect()),
        Bson::Document(doc) => Value::Object(doc_to_json_map(doc)),
        Bson::Boolean(b) => Value::Bool(*b),
        Bson::Null | Bson::Undefined => Value::Null,
        Bson::Int32(i) => Value::Number((*i).into()),
        Bson::Int64(i) => Value::Number((*i).into()),
        Bson::ObjectId(oid) => Value::String(oid.to_hex()),
        Bson::DateTime(dt) => {
            let millis = dt.timestamp_millis();
            let chrono_dt = DateTime::<Utc>::from_timestamp_millis(millis)
                .unwrap_or_else(Utc::now);
            Value::String(chrono_dt.to_rfc3339_opts(SecondsFormat::Millis, true))
        }
        Bson::Decimal128(d) => d
            .to_string()
            .parse::<f64>()
            .ok()
            .and_then(serde_json::Number::from_f64)
            .map(Value::Number)
            .unwrap_or_else(|| Value::String(d.to_string())),
        other => Value::String(other.to_string()),
    }
}

pub fn doc_to_json_map(doc: &Document) -> Map<String, Value> {
    let mut map = Map::new();
    for (k, v) in doc.iter() {
        map.insert(k.clone(), bson_to_json(v));
    }
    map
}

pub fn doc_to_json(doc: &Document) -> Value {
    Value::Object(doc_to_json_map(doc))
}

pub fn docs_to_json(docs: &[Document]) -> Vec<Value> {
    docs.iter().map(doc_to_json).collect()
}

pub fn json_to_bson(val: &Value) -> Bson {
    match val {
        Value::Null => Bson::Null,
        Value::Bool(b) => Bson::Boolean(*b),
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                if let Ok(i32_v) = i32::try_from(i) {
                    Bson::Int32(i32_v)
                } else {
                    Bson::Int64(i)
                }
            } else if let Some(f) = n.as_f64() {
                Bson::Double(f)
            } else {
                Bson::Null
            }
        }
        Value::String(s) => Bson::String(s.clone()),
        Value::Array(arr) => Bson::Array(arr.iter().map(json_to_bson).collect()),
        Value::Object(map) => {
            let mut d = Document::new();
            for (k, v) in map {
                d.insert(k, json_to_bson(v));
            }
            Bson::Document(d)
        }
    }
}

pub fn get_id_string(doc: &Document, field: &str) -> Option<String> {
    match doc.get(field) {
        Some(Bson::ObjectId(oid)) => Some(oid.to_hex()),
        Some(Bson::String(s)) => Some(s.clone()),
        _ => None,
    }
}

pub fn sanitize_preferences_for_client(raw_prefs: Option<&Document>) -> Value {
    let Some(prefs) = raw_prefs else {
        return Value::Object(Map::new());
    };
    let mut result = doc_to_json_map(prefs);

    if let Some(Value::Object(mut vs)) = result.remove("vaultSettings") {
        let has_hash = vs
            .get("vaultPasswordHash")
            .and_then(|v| v.as_str())
            .map(|s| !s.is_empty())
            .unwrap_or(false);
        vs.remove("vaultPasswordHash");
        let is_init = vs
            .get("isInitialized")
            .and_then(|v| v.as_bool())
            .unwrap_or(false)
            || has_hash;
        vs.insert("isInitialized".to_string(), Value::Bool(is_init));
        result.insert("vaultSettings".to_string(), Value::Object(vs));
    }

    if let Some(Value::Object(mut ss)) = result.remove("sectionSecurity") {
        let has_hash = ss
            .get("passwordHash")
            .and_then(|v| v.as_str())
            .map(|s| !s.is_empty())
            .unwrap_or(false);
        ss.remove("passwordHash");
        let is_init = ss
            .get("isInitialized")
            .and_then(|v| v.as_bool())
            .unwrap_or(false)
            || has_hash;
        ss.insert("isInitialized".to_string(), Value::Bool(is_init));
        result.insert("sectionSecurity".to_string(), Value::Object(ss));
    }

    if let Some(Value::Object(mut al)) = result.remove("appLockSettings") {
        let has_custom_pin = al
            .get("appLockPinHash")
            .and_then(|v| v.as_str())
            .map(|s| !s.is_empty())
            .unwrap_or(false);
        al.remove("appLockPinHash");
        al.insert("hasCustomPin".to_string(), Value::Bool(has_custom_pin));
        result.insert("appLockSettings".to_string(), Value::Object(al));
    }

    if let Some(Value::Object(mut bio)) = result.remove("biometricSettings") {
        let safe_creds: Vec<Value> = bio
            .get("credentials")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|item| {
                        let obj = item.as_object()?;
                        let cred_id = obj.get("credentialId")?.as_str()?.to_string();
                        if cred_id.is_empty() {
                            return None;
                        }
                        let mut safe = Map::new();
                        safe.insert("credentialId".to_string(), Value::String(cred_id));
                        safe.insert(
                            "deviceName".to_string(),
                            Value::String(
                                obj.get("deviceName")
                                    .and_then(|d| d.as_str())
                                    .unwrap_or("Registered Device")
                                    .to_string(),
                            ),
                        );
                        if let Some(enrolled) = obj.get("enrolledAt") {
                            safe.insert("enrolledAt".to_string(), enrolled.clone());
                        }
                        Some(Value::Object(safe))
                    })
                    .collect()
            })
            .unwrap_or_default();

        let legacy_enrolled = bio
            .get("publicKey")
            .and_then(|v| v.as_str())
            .map(|s| !s.is_empty())
            .unwrap_or(false)
            && bio
                .get("credentialId")
                .and_then(|v| v.as_str())
                .map(|s| !s.is_empty())
                .unwrap_or(false);

        let is_enrolled = !safe_creds.is_empty() || legacy_enrolled;
        bio.remove("publicKey");
        bio.remove("credentialId");
        bio.remove("counter");
        bio.remove("transports");
        bio.insert("credentials".to_string(), Value::Array(safe_creds));
        bio.insert("isEnrolled".to_string(), Value::Bool(is_enrolled));
        result.insert("biometricSettings".to_string(), Value::Object(bio));
    }

    if let Some(Value::Object(mut ai)) = result.remove("aiSettings") {
        let has_key = ai
            .get("encryptedCustomApiKey")
            .and_then(|v| v.as_str())
            .map(|s| !s.is_empty())
            .unwrap_or(false)
            || ai
                .get("encryptedGeminiApiKey")
                .and_then(|v| v.as_str())
                .map(|s| !s.is_empty())
                .unwrap_or(false)
            || ai
                .get("hasCustomApiKey")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
        ai.remove("encryptedCustomApiKey");
        ai.remove("encryptedGeminiApiKey");
        ai.insert("hasCustomApiKey".to_string(), Value::Bool(has_key));
        result.insert("aiSettings".to_string(), Value::Object(ai));
    }

    Value::Object(result)
}

pub fn sanitize_user_for_client(user: &Document) -> Value {
    let mut map = doc_to_json_map(user);
    map.remove("passwordHash");
    if let Ok(prefs_doc) = user.get_document("preferences") {
        map.insert(
            "preferences".to_string(),
            sanitize_preferences_for_client(Some(prefs_doc)),
        );
    }
    Value::Object(map)
}
