use std::cmp::Reverse;

use rand::{Rng, seq::SliceRandom};
use serde::Serialize;
use sqlx::{FromRow, PgConnection};
use utoipa::ToSchema;
use uuid::Uuid;

use super::{Channels, Result, health, models};

/// No connection details or credentials in a selection or preview.
#[derive(Clone, Debug, FromRow, Serialize, ToSchema)]
pub struct Route {
    pub channel_id: Uuid,
    pub model_id: Uuid,
    pub model: String,
    pub priority: i32,
    pub model_priority: i32,
    pub weight: i32,
    pub model_weight: i32,
}

// Validate the destination before ranking legacy channels. Keep the URL out
// of the serializable route and out of debug output.
#[derive(FromRow)]
struct Candidate {
    base_url: String,
    #[sqlx(flatten)]
    route: Route,
}

fn rank(routes: &mut [Route]) {
    routes.sort_unstable_by_key(|r| {
        (
            Reverse(r.priority),
            Reverse(r.model_priority),
            Reverse(r.weight),
            r.channel_id,
            Reverse(r.model_weight),
            r.model_id,
        )
    });
}

fn choose<'a>(ranked: &'a [Route], rng: &mut impl Rng) -> Option<&'a Route> {
    let first = ranked.first()?;
    let end = ranked.partition_point(|r| {
        (r.priority, r.model_priority) == (first.priority, first.model_priority)
    });
    // Draw once per channel, then once among its eligible models. Adding a model
    // must not increase the channel's share of traffic.
    let channels: Vec<_> = ranked[..end]
        .chunk_by(|a, b| a.channel_id == b.channel_id)
        .collect();
    let models = channels
        .choose_weighted(rng, |c| u64::from(c[0].weight as u32))
        .ok()?;
    models
        .choose_weighted(rng, |m| u64::from(m.model_weight as u32))
        .ok()
}

impl Channels {
    pub async fn candidates(&self, capabilities: &[String]) -> Result<Vec<Route>> {
        models::validate(capabilities, false)?;
        let mut conn = self.0.acquire().await?;
        Self::candidates_on(&mut conn, capabilities).await
    }

    async fn candidates_on(conn: &mut PgConnection, capabilities: &[String]) -> Result<Vec<Route>> {
        let mut routes: Vec<_> = sqlx::query_as::<_, Candidate>(
            "SELECT c.base_url, c.id AS channel_id, m.id AS model_id, m.model, c.priority,
                    m.priority AS model_priority, c.weight, m.weight AS model_weight
             FROM channels c JOIN channel_model_overview m ON m.channel_id=c.id
             WHERE c.enabled AND m.enabled AND c.health_status <> 'unhealthy'
               AND m.capabilities @> $1::text[] AND m.capabilities && $2::text[]",
        )
        .bind(capabilities)
        .bind(models::TYPES)
        .fetch_all(conn)
        .await?
        .into_iter()
        .filter(|c| health::base_url(&c.base_url).is_ok())
        .map(|c| c.route)
        .collect();
        rank(&mut routes);
        Ok(routes)
    }

    pub(crate) async fn music_route(conn: &mut PgConnection) -> Result<Option<(Route, bool)>> {
        let routes = Self::candidates_on(conn, &["music".into()]).await?;
        let Some(route) = choose(&routes, &mut rand::thread_rng()).cloned() else {
            return Ok(None);
        };
        // Ask the masked view for presence only. Never load credential bytes.
        let has_key: bool = sqlx::query_scalar(
            "SELECT api_key_masked IS NOT NULL FROM channel_overview WHERE id = $1",
        )
        .bind(route.channel_id)
        .fetch_one(conn)
        .await?;
        Ok(Some((route, has_key)))
    }

    pub async fn select_route(&self, capabilities: &[String]) -> Result<Option<Route>> {
        let routes = self.candidates(capabilities).await?;
        Ok(choose(&routes, &mut rand::thread_rng()).cloned())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rand::{SeedableRng, rngs::StdRng};

    fn candidate(
        channel: u128,
        priority: i32,
        model_priority: i32,
        weight: i32,
        model_weight: i32,
    ) -> Route {
        Route {
            channel_id: Uuid::from_u128(channel),
            model_id: Uuid::new_v4(),
            model: String::new(),
            priority,
            model_priority,
            weight,
            model_weight,
        }
    }

    #[test]
    fn priorities_precede_weights_and_ties_are_stable() {
        let mut routes = vec![
            candidate(1, -1, i32::MAX, i32::MAX, 1),
            candidate(2, 3, 1, 90, 2),
            candidate(3, 3, 2, 1, 1),
            candidate(4, 3, 2, 2, 1),
            candidate(5, 3, 2, 1, 1),
        ];
        rank(&mut routes);
        let ids: Vec<_> = routes.iter().map(|r| r.channel_id.as_u128()).collect();
        assert_eq!(ids, [4, 3, 5, 2, 1]);
        let mut rng = StdRng::seed_from_u64(1);
        assert!(choose(&[], &mut rng).is_none());
        for _ in 0..100 {
            let route = choose(&routes, &mut rng).unwrap();
            assert_eq!((route.priority, route.model_priority), (3, 2));
        }
    }

    #[test]
    fn channel_and_model_weight_are_independent() {
        let mut routes = vec![
            candidate(1, 1, 0, 3, 1),
            candidate(1, 1, 0, 3, 3),
            candidate(2, 1, 0, 1, 1),
        ];
        rank(&mut routes);
        let mut rng = StdRng::seed_from_u64(42);
        let mut counts = [0usize; 3];
        for _ in 0..10000 {
            let selected = choose(&routes, &mut rng).unwrap();
            let index = routes
                .iter()
                .position(|r| r.model_id == selected.model_id)
                .unwrap();
            counts[index] += 1;
        }
        for (count, expected) in counts.into_iter().zip([5625, 1875, 2500]) {
            assert!(count.abs_diff(expected) < 250);
        }
    }
}
