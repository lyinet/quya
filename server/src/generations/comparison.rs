//! One reversible local comparison per draft. The provider map stays server-side.
use super::*;
use crate::providers::{LocalMusicProvider, MockRoute, MusicAdapter, preview_request};
use base64::{Engine, engine::general_purpose::STANDARD};
use sqlx::types::Json;

use GenerationError::ComparisonConflict;

#[derive(Clone, Copy, Debug, Deserialize, Serialize, ToSchema, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ComparisonAction {
    Start,
    First,
    Second,
    Tie,
    Undo,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ComparisonCommand {
    revision: i32,
    version: i64,
    action: ComparisonAction,
}

#[derive(Serialize, ToSchema)]
pub struct ProviderComparison {
    draft_id: Uuid,
    revision: i32,
    version: i64,
    pair: Option<ComparisonPair>,
}

/// Canonical PCM WAV, standard base64, in listening order.
#[derive(Serialize, ToSchema)]
pub struct ComparisonPair {
    first: String,
    second: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    reveal: Option<ComparisonReveal>,
}

#[derive(Serialize, ToSchema)]
pub struct ComparisonReveal {
    vote: ComparisonAction,
    first: ProviderScore,
    second: ProviderScore,
    ties: i64,
    samples: i64,
}

#[derive(Serialize, ToSchema)]
pub struct ProviderScore {
    provider: MockRoute,
    wins: i64,
}

// Private storage shape. Never serialize this type into a public response.
#[derive(Serialize, Deserialize)]
struct Pair {
    revision: i32,
    reversed: bool,
    first: String,
    second: String,
    vote: Option<ComparisonAction>,
}

impl Pair {
    async fn generate(
        source: Source,
        providers: [LocalMusicProvider; 2],
        reversed: bool,
    ) -> Result<Self, GenerationError> {
        let revision = source.revision;
        let mut params = source.preview_params(ProviderProfile::Balanced, None, None);
        prepare_preview(&mut params, None);
        params["provider"] = json!("mock");
        params["source_revision"] = json!(revision);
        let (request, _) = preview_request(Uuid::new_v4(), &params.to_string())
            .map_err(|_| GenerationError::Invalid)?;
        // No queue, credentials, holds or public artifacts. Finish both before writing.
        let [a, b] = providers;
        let a = MusicAdapter(&a)
            .generate(&request, false)
            .await
            .map_err(|_| GenerationError::Invalid)?;
        let b = MusicAdapter(&b)
            .generate(&request, false)
            .await
            .map_err(|_| GenerationError::Invalid)?;
        let (first, second) = if reversed { (b, a) } else { (a, b) };
        Ok(Self {
            revision,
            reversed,
            first: STANDARD.encode(first.output.bytes),
            second: STANDARD.encode(second.output.bytes),
            vote: None,
        })
    }

    fn public(self, totals: [i64; 3]) -> ComparisonPair {
        let [wins_a, wins_b, ties] = totals;
        let reveal = self.vote.map(|vote| {
            let a = ProviderScore {
                provider: MockRoute::MockA,
                wins: wins_a,
            };
            let b = ProviderScore {
                provider: MockRoute::MockB,
                wins: wins_b,
            };
            let (first, second) = if self.reversed { (b, a) } else { (a, b) };
            ComparisonReveal {
                vote,
                first,
                second,
                ties,
                samples: wins_a + wins_b + ties,
            }
        });
        ComparisonPair {
            first: self.first,
            second: self.second,
            reveal,
        }
    }
}

#[derive(Default, FromRow)]
struct Board {
    version: i64,
    pair: Option<Json<Pair>>,
    wins_a: i32,
    wins_b: i32,
    ties: i32,
}

impl Board {
    fn current(&self, revision: i32) -> Option<&Pair> {
        self.pair.as_deref().filter(|p| p.revision == revision)
    }

    async fn apply(
        &mut self,
        source: Source,
        command: ComparisonCommand,
    ) -> Result<(), GenerationError> {
        use ComparisonAction::*;
        if command.revision != source.revision || command.version != self.version {
            return Err(ComparisonConflict);
        }
        if command.action == Start {
            if self
                .current(source.revision)
                .is_some_and(|p| p.vote.is_none())
            {
                return Err(ComparisonConflict);
            }
            let providers = LocalMusicProvider::blind_pair(&mut rand::thread_rng());
            self.pair = Some(Json(
                Pair::generate(source, providers, rand::random()).await?,
            ));
        } else {
            let pair = self
                .pair
                .as_deref_mut()
                .filter(|p| p.revision == source.revision)
                .ok_or(ComparisonConflict)?;
            let (vote, delta) = match (command.action, pair.vote) {
                (Undo, Some(previous)) => (previous, -1),
                (choice @ (First | Second | Tie), None) => (choice, 1),
                _ => return Err(ComparisonConflict),
            };
            if vote == Tie {
                self.ties += delta;
            } else if (vote == First) != pair.reversed {
                self.wins_a += delta;
            } else {
                self.wins_b += delta;
            }
            pair.vote = (delta == 1).then_some(vote);
        }
        self.version += 1;
        Ok(())
    }
}

impl Workspace {
    pub async fn provider_comparison(
        &self,
        draft_id: Uuid,
        command: Option<ComparisonCommand>,
    ) -> Result<ProviderComparison, GenerationError> {
        let mut tx = self.db.begin().await?;
        // Serialize creation, votes and revision changes on the same owned draft.
        let source = Source::lock(&mut tx, self.user_id, draft_id).await?;
        let revision = source.revision;
        let mut board: Board = sqlx::query_as(
            "SELECT version, pair, wins_a, wins_b, ties FROM provider_comparisons
             WHERE user_id=$1 AND draft_id=$2",
        )
        .bind(self.user_id)
        .bind(draft_id)
        .fetch_optional(&mut *tx)
        .await?
        .unwrap_or_default();
        if let Some(command) = command {
            board.apply(source, command).await?;
            sqlx::query(
                "INSERT INTO provider_comparisons (user_id, draft_id, version, pair, wins_a, wins_b, ties)
                 VALUES ($1,$2,$3,$4,$5,$6,$7)
                 ON CONFLICT (user_id, draft_id) DO UPDATE SET version=EXCLUDED.version,
                 pair=EXCLUDED.pair, wins_a=EXCLUDED.wins_a, wins_b=EXCLUDED.wins_b, ties=EXCLUDED.ties"
            ).bind(self.user_id).bind(draft_id).bind(board.version).bind(&board.pair)
                .bind(board.wins_a).bind(board.wins_b).bind(board.ties).execute(&mut *tx).await?;
        }
        let totals = if board.current(revision).is_some_and(|p| p.vote.is_some()) {
            let (a,b,t): (i64,i64,i64) = sqlx::query_as(
                "SELECT SUM(wins_a), SUM(wins_b), SUM(ties) FROM provider_comparisons WHERE user_id=$1"
            ).bind(self.user_id).fetch_one(&mut *tx).await?;
            [a, b, t]
        } else {
            [0; 3]
        };
        tx.commit().await?;
        let pair = board
            .pair
            .filter(|p| p.revision == revision)
            .map(|Json(p)| p.public(totals));
        Ok(ProviderComparison {
            draft_id,
            revision,
            version: board.version,
            pair,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ComparisonAction::*;
    use rand::{SeedableRng, rngs::StdRng};

    fn draft(revision: i32) -> Source {
        Source {
            song_id: Uuid::nil(),
            project_id: Uuid::nil(),
            revision,
            head_revision: 1,
            params: json!({"direction":{"title":"Fixture","genre":"pop","mood":"calm",
                "instruments":["synth"],"vocals":"soft","perspective":"first"},
                "simulate_failure":true}),
            sections: Json(
                serde_json::from_value(json!([{"kind":"verse","text":"One","chords":["C"]}]))
                    .unwrap(),
            ),
        }
    }

    fn command(version: i64, action: ComparisonAction) -> ComparisonCommand {
        ComparisonCommand {
            version,
            revision: 2,
            action,
        }
    }

    fn response(board: &Board) -> Value {
        let pair: Pair = serde_json::from_value(json!(board.pair)).unwrap();
        let totals = [board.wins_a.into(), board.wins_b.into(), board.ties.into()];
        json!(ProviderComparison {
            draft_id: Uuid::nil(),
            revision: 2,
            version: board.version,
            pair: Some(pair.public(totals))
        })
    }

    #[tokio::test]
    async fn provider_comparison_same_request_anonymous_audio_and_both_orders() {
        let generate = || LocalMusicProvider::blind_pair(&mut StdRng::seed_from_u64(42));
        let [a, b] = generate();
        assert_eq!([a.route, b.route], [MockRoute::MockA, MockRoute::MockB]);
        let expected = json!({"direction":draft(2).params["direction"],
            "sections":[{"kind":"verse","text":"One","chords":["C"]}]});
        let request = preview_request(
            Uuid::nil(),
            &json!({"provider":"mock","source_revision":2,
            "direction":expected["direction"],"sections":expected["sections"]})
            .to_string(),
        )
        .unwrap()
        .0;
        let wav_a = MusicAdapter(&a)
            .generate(&request, false)
            .await
            .unwrap()
            .output
            .bytes;
        let wav_b = MusicAdapter(&b)
            .generate(&request, false)
            .await
            .unwrap()
            .output
            .bytes;
        assert_ne!(wav_a, wav_b);
        for reversed in [false, true] {
            let pair = Pair::generate(draft(2), generate(), reversed)
                .await
                .unwrap();
            let (first, second) = if reversed {
                (&wav_b, &wav_a)
            } else {
                (&wav_a, &wav_b)
            };
            let mut board = Board {
                pair: Some(Json(pair)),
                version: 1,
                ..Board::default()
            };
            let blind = response(&board);
            assert_eq!(
                blind["pair"],
                json!({"first": STANDARD.encode(first),"second": STANDARD.encode(second)})
            );
            assert!(!blind.to_string().contains("mock_"));
            board.apply(draft(2), command(1, First)).await.unwrap();
            let reveal = &response(&board)["pair"]["reveal"];
            assert_eq!(
                reveal["first"]["provider"],
                if reversed { "mock_b" } else { "mock_a" }
            );
            assert_eq!(reveal["first"]["wins"], 1);
            board.apply(draft(2), command(2, Undo)).await.unwrap();
            assert_eq!(response(&board)["pair"], blind["pair"]);
            assert_eq!((board.wins_a, board.wins_b, board.ties), (0, 0, 0));
        }
    }

    #[tokio::test]
    async fn provider_comparison_ties_undo_and_multiple_rounds() {
        let mut board = Board::default();
        let mut receipts = Vec::new();
        for action in [Start, First, Undo, Tie, Start, Second, Undo, First] {
            board
                .apply(draft(2), command(board.version, action))
                .await
                .unwrap();
            receipts.push(response(&board));
        }
        let reveal = |i: usize| &receipts[i]["pair"]["reveal"];
        assert_eq!(reveal(1)["samples"], 1);
        assert_eq!(receipts[0]["pair"], receipts[2]["pair"]);
        assert_eq!(reveal(3)["ties"], 1);
        assert_eq!(reveal(3)["samples"], 1);
        assert_eq!(reveal(3)["first"]["wins"], 0);
        assert_eq!(reveal(3)["second"]["wins"], 0);
        assert!(reveal(4).is_null());
        assert_eq!(reveal(5)["samples"], 2);
        assert_eq!(reveal(5)["second"]["wins"], 1);
        assert_eq!(receipts[4]["pair"], receipts[6]["pair"]);
        assert_eq!(reveal(7)["first"]["wins"], 1);
        assert_eq!(reveal(7)["second"]["wins"], 0);
        assert_eq!(reveal(7)["ties"], 1);
        assert_eq!(reveal(7)["samples"], 2);
        if std::env::var_os("QUYA_WRITE_COMPARISON_FIXTURE").is_some() {
            std::fs::write(
                std::env::temp_dir().join("comparison-fixture.json"),
                serde_json::to_vec(&receipts).unwrap(),
            )
            .unwrap();
        }
    }

    #[tokio::test]
    async fn provider_comparison_rejects_duplicates_stale_revision_and_client_routes() {
        for action in [json!("mock_a"), json!("reveal"), json!({"first":"mock_a"})] {
            assert!(
                serde_json::from_value::<ComparisonCommand>(
                    json!({"revision":2,"version":1,"action":action})
                )
                .is_err()
            );
        }
        assert!(
            serde_json::from_value::<ComparisonCommand>(
                json!({"revision":2,"version":1,"action":"first","reversed":true})
            )
            .is_err()
        );
        let mut board = Board::default();
        assert!(board.apply(draft(2), command(0, Tie)).await.is_err());
        board.apply(draft(2), command(0, Start)).await.unwrap();
        assert!(board.apply(draft(2), command(1, Start)).await.is_err());
        assert!(board.apply(draft(3), command(1, First)).await.is_err());
        assert!(board.apply(draft(2), command(1, Undo)).await.is_err());
        board.apply(draft(2), command(1, Second)).await.unwrap();
        for bad in [command(1, Undo), command(2, Tie), command(2, Second)] {
            assert!(board.apply(draft(2), bad).await.is_err());
        }
        board.apply(draft(2), command(2, Undo)).await.unwrap();
        assert!(board.apply(draft(2), command(1, Second)).await.is_err());
        assert!(board.current(3).is_none());
        let next = |action| ComparisonCommand {
            revision: 3,
            version: 3,
            action,
        };
        assert!(board.apply(draft(3), next(First)).await.is_err());
        board.apply(draft(3), next(Start)).await.unwrap();
        assert_eq!(board.version, 4);
        assert!(board.current(3).is_some());
    }
}
