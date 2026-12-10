use mongodb::bson::Document;
use mongodb::options::ClientOptions;
use mongodb::{Client, Collection, Database};

#[derive(Clone)]
pub struct Db {
    #[allow(dead_code)]
    pub client: Client,
    pub database: Database,
}

impl Db {
    pub async fn connect(uri: &str) -> Result<Self, mongodb::error::Error> {
        let options = ClientOptions::parse(uri).await?;
        let db_name = options
            .default_database
            .clone()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "test".to_string());
        let client = Client::with_options(options)?;
        let database = client.database(&db_name);
        tracing::info!("Connected to MongoDB database '{}'", db_name);
        Ok(Self { client, database })
    }

    pub fn col(&self, name: &str) -> Collection<Document> {
        self.database.collection::<Document>(name)
    }
}

