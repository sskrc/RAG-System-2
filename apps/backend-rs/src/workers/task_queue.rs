use redis::AsyncCommands;
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct Task {
    pub id: String,
    pub task_type: String,
    pub payload: serde_json::Value,
}

pub struct TaskQueue {
    client: redis::Client,
}

impl TaskQueue {
    pub fn new(url: &str) -> redis::RedisResult<Self> {
        let client = redis::Client::open(url)?;
        Ok(Self { client })
    }

    pub async fn enqueue(&self, task: &Task) -> redis::RedisResult<()> {
        let mut conn = self.client.get_multiplexed_async_connection().await?;
        let json = serde_json::to_string(task).map_err(|e| {
            redis::RedisError::from((
                redis::ErrorKind::IoError,
                "Serialization failed",
                e.to_string(),
            ))
        })?;

        let queue_name = format!("tasks:{}", task.task_type);
        conn.lpush::<_, _, ()>(queue_name, json).await?;
        Ok(())
    }

    pub fn enqueue_sync(&self, task: &Task) -> redis::RedisResult<()> {
        let mut conn = self.client.get_connection()?;
        let json = serde_json::to_string(task).map_err(|e| {
            redis::RedisError::from((
                redis::ErrorKind::IoError,
                "Serialization failed",
                e.to_string(),
            ))
        })?;

        let queue_name = format!("tasks:{}", task.task_type);
        let _: () = redis::cmd("LPUSH")
            .arg(queue_name)
            .arg(json)
            .query(&mut conn)?;
        Ok(())
    }

    pub async fn brpop_message(
        &self,
        queue_name: &str,
        timeout_secs: usize,
    ) -> redis::RedisResult<Option<String>> {
        let mut conn = self.client.get_multiplexed_async_connection().await?;
        let result: Option<(String, String)> = redis::cmd("BRPOP")
            .arg(queue_name)
            .arg(timeout_secs)
            .query_async(&mut conn)
            .await?;
        Ok(result.map(|(_, message)| message))
    }

    pub async fn list_pending_tasks(&self) -> redis::RedisResult<Vec<Task>> {
        let mut conn = self.client.get_multiplexed_async_connection().await?;

        let keys: Vec<String> = redis::cmd("KEYS")
            .arg("tasks:*")
            .query_async(&mut conn)
            .await?;

        let mut all_tasks = Vec::new();
        for key in keys {
            let items: Vec<String> = conn.lrange(&key, 0, -1).await?;
            for item in items {
                if let Ok(task) = serde_json::from_str::<Task>(&item) {
                    all_tasks.push(task);
                }
            }
        }

        Ok(all_tasks)
    }
}
