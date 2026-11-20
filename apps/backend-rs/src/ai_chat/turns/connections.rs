//! Where a turn's model is called: AI-Router, through the one token of the
//! settings. The engine had a table of connections (AI-Router, and external
//! APIs it called itself) from its file; here there is the one, and the name a
//! model row's key is written with (`router/<model>`) stays what it was.

use ai_harness::ModelRow;

/// What a connection reaches.
#[derive(Debug, Clone)]
pub enum Reach {
    /// AI-Router (`ai_router_url`), with the token of the settings.
    Router,
}

/// One connection.
#[derive(Debug, Clone)]
pub struct Connection {
    pub name: String,
    /// Whether what a read returns waits for the user's click (SR-25).
    pub confirm_reads: bool,
    pub reach: Reach,
}

impl Connection {
    /// The models of an external API's connection: none, there is none.
    pub fn direct_rows(&self) -> Vec<ModelRow> {
        Vec::new()
    }
}

/// The connections of the engine: AI-Router's.
#[derive(Debug, Clone)]
pub struct Connections(Vec<Connection>);

impl Default for Connections {
    fn default() -> Self {
        Self(vec![Connection { name: super::caller::ROUTER_CONNECTION.to_string(), confirm_reads: true, reach: Reach::Router }])
    }
}

impl Connections {
    pub fn get(&self, name: &str) -> Option<&Connection> {
        self.0.iter().find(|connection| connection.name == name)
    }

    pub fn iter(&self) -> impl Iterator<Item = &Connection> {
        self.0.iter()
    }
}
