//! Authenticated lyric drafts / 登录后可用的歌词草稿。
use axum::{
    Json, Router,
    http::{StatusCode, header},
    response::IntoResponse,
    routing::{get, post},
};
use quya_server::{
    domain::SongVersion,
    drafts::{
        ChangeHead, ComparisonError, Draft, DraftError, DraftNode, DraftSnapshot, DraftSummary,
        LyricPair, ReleaseSheet, RestoreLyrics, ReviewChange, SaveDraft, SectionReview,
        VersionComparison, VersionReuse,
    },
    lyric_analysis::{AnalyzeLyrics, LyricAnalysis},
};
use uuid::Uuid;

use super::Session;
use crate::input::{Id, ListQuery, Pagination, Payload, body, id, page};
use crate::{ApiError, AppState, ErrorResponse};

pub(super) fn routes() -> Router<AppState> {
    Router::new()
        .route("/songs/{song_id}/release-sheet", get(release_sheet))
        .route(
            "/versions/{version_id}/compare/{other_id}",
            get(compare_versions),
        )
        .route(
            "/versions/{version_id}/lyrics-diff/{other_id}",
            get(lyric_pair),
        )
        .route("/versions/{version_id}/reuse", get(reuse))
        .route(
            "/versions/{version_id}/restore-lyrics",
            post(restore_lyrics),
        )
        .route("/drafts", get(list))
        .route("/drafts/analyze", post(analyze))
        .route("/drafts/{id}", get(detail).put(save))
        .route(
            "/drafts/{id}/section-review",
            get(review).post(change_review),
        )
        .route("/drafts/{id}/history", get(history).post(change_head))
        .route("/drafts/{id}/history/{revision}", get(snapshot))
}

impl From<DraftError> for ApiError {
    fn from(error: DraftError) -> Self {
        match error {
            DraftError::Database(err) => err.into(),
            DraftError::Invalid => Self::bad_request("Invalid draft / 草稿内容无效"),
            DraftError::Changed => Self::new(
                StatusCode::CONFLICT,
                "draft_changed",
                "Draft, direction or source changed / 草稿、创作方向或来源已变更",
            ),
            DraftError::NoLyrics => Self::new(
                StatusCode::CONFLICT,
                "restore_lyrics_empty",
                "This version has no saved lyrics / 此版本没有已保存的歌词 / 此版本沒有已儲存的歌詞",
            ),
        }
    }
}

/// Most recently saved first. 最近保存的草稿在前。
#[utoipa::path(get, path = "/drafts", params(Pagination),
    responses((status = 200, body = [DraftSummary]), (status = 400, body = ErrorResponse),
        (status = 401, body = ErrorResponse)), security(("bearerAuth" = [])))]
pub(super) async fn list(
    Session(repo): Session,
    query: ListQuery,
) -> Result<Json<Vec<DraftSummary>>, ApiError> {
    Ok(Json(repo.drafts(page(query)?).await?))
}

/// Analyze up to 512 lyric lines without saving. 分析当前歌词，不保存草稿。分析目前歌詞，不儲存草稿。
#[utoipa::path(post, path = "/drafts/analyze", request_body = AnalyzeLyrics,
    responses((status = 200, body = LyricAnalysis), (status = 400, body = ErrorResponse),
        (status = 401, body = ErrorResponse)), security(("bearerAuth" = [])))]
pub(super) async fn analyze(
    _: Session,
    payload: Payload<AnalyzeLyrics>,
) -> Result<impl IntoResponse, ApiError> {
    let report = body(payload)?.analyze().ok_or_else(|| {
        ApiError::bad_request(
            "Expected 1–512 lyric lines. / 请输入 1–512 行有效歌词。 / 請輸入 1–512 行有效歌詞。",
        )
    })?;
    Ok(([(header::CACHE_CONTROL, "no-store")], Json(report)))
}

/// Reopen a version with its original direction. 按草稿 ID 恢复原方案与歌词。
#[utoipa::path(get, path = "/drafts/{id}", params(("id" = Uuid, Path)),
    responses((status = 200, body = Draft), (status = 400, body = ErrorResponse),
        (status = 401, body = ErrorResponse), (status = 404, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
pub(super) async fn detail(Session(repo): Session, path: Id) -> Result<Json<Draft>, ApiError> {
    Ok(Json(repo.draft(id(path)?).await?))
}

/// Reuse the same client UUID on retries. 首次传 start，重试和编辑均沿用同一草稿 ID。
/// Save energy_plan for preview. Only arrangement is used for generation.
/// energy_plan 保存预览，生成只用 arrangement。energy_plan 儲存預覽，產生時只用 arrangement。
#[utoipa::path(put, path = "/drafts/{id}", params(("id" = Uuid, Path)), request_body = SaveDraft,
    responses((status = 200, body = Draft), (status = 400, body = ErrorResponse),
        (status = 401, body = ErrorResponse), (status = 404, body = ErrorResponse),
        (status = 409, body = ErrorResponse)), security(("bearerAuth" = [])))]
pub(super) async fn save(
    Session(repo): Session,
    path: Id,
    payload: Payload<SaveDraft>,
) -> Result<Json<Draft>, ApiError> {
    Ok(Json(repo.save_draft(id(path)?, body(payload)?).await?))
}

/// Read the saved draft's section threads, including detached discussions.
#[utoipa::path(get, path="/drafts/{id}/section-review", params(("id" = Uuid, Path)),
    responses((status=200, body=SectionReview), (status=401, body=ErrorResponse),
        (status=404, body=ErrorResponse)), security(("bearerAuth"=[])))]
pub(super) async fn review(
    Session(repo): Session,
    path: Id,
) -> Result<Json<SectionReview>, ApiError> {
    Ok(Json(repo.section_review(id(path)?, None).await?))
}

/// Comment, reply or change resolution against the last seen review and lyric revisions.
#[utoipa::path(post, path="/drafts/{id}/section-review", params(("id" = Uuid, Path)),
    request_body=ReviewChange, responses((status=200, body=SectionReview),
        (status=400, body=ErrorResponse), (status=401, body=ErrorResponse),
        (status=404, body=ErrorResponse), (status=409, body=ErrorResponse),
        (status=422, body=ErrorResponse)), security(("bearerAuth"=[])))]
pub(super) async fn change_review(
    Session(repo): Session,
    path: Id,
    payload: Payload<ReviewChange>,
) -> Result<Json<SectionReview>, ApiError> {
    Ok(Json(
        repo.section_review(id(path)?, Some(body(payload)?)).await?,
    ))
}

/// Branch metadata for an owned draft. 草稿版本树。草稿版本樹。
#[utoipa::path(get, path = "/drafts/{id}/history", params(("id" = Uuid, Path)),
    responses((status = 200, body = [DraftNode]), (status = 401, body = ErrorResponse),
        (status = 404, body = ErrorResponse)), security(("bearerAuth" = [])))]
pub(super) async fn history(
    Session(repo): Session,
    path: Id,
) -> Result<Json<Vec<DraftNode>>, ApiError> {
    Ok(Json(repo.draft_history(id(path)?).await?))
}

/// One immutable revision. 单个历史快照。單一歷史快照。
#[utoipa::path(get, path = "/drafts/{id}/history/{revision}",
    params(("id" = Uuid, Path), ("revision" = i32, Path)),
    responses((status = 200, body = DraftSnapshot), (status = 401, body = ErrorResponse),
        (status = 404, body = ErrorResponse)), security(("bearerAuth" = [])))]
pub(super) async fn snapshot(
    Session(repo): Session,
    path: Id<(Uuid, i32)>,
) -> Result<Json<DraftSnapshot>, ApiError> {
    let (draft, revision) = id(path)?;
    Ok(Json(repo.draft_snapshot(draft, revision).await?))
}

/// Fork, switch or merge by section. 分叉、切换或按段落合并。分支、切換或按段落合併。
#[utoipa::path(post, path = "/drafts/{id}/history", params(("id" = Uuid, Path)),
    request_body = ChangeHead, responses((status = 200, body = Draft),
        (status = 400, body = ErrorResponse), (status = 401, body = ErrorResponse),
        (status = 404, body = ErrorResponse), (status = 409, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
pub(super) async fn change_head(
    Session(repo): Session,
    path: Id,
    payload: Payload<ChangeHead>,
) -> Result<Json<Draft>, ApiError> {
    Ok(Json(repo.change_head(id(path)?, body(payload)?).await?))
}

/// Read the current release for export. 读取本账号歌曲的正式版发布单数据。
#[utoipa::path(get, path = "/songs/{song_id}/release-sheet", params(("song_id" = Uuid, Path)),
    responses((status = 200, body = ReleaseSheet), (status = 400, body = ErrorResponse),
        (status = 401, body = ErrorResponse), (status = 404, description = "Song or release unavailable / 歌曲或正式版不可用", body = ErrorResponse)),
    security(("bearerAuth" = [])))]
pub(super) async fn release_sheet(
    Session(repo): Session,
    path: Id,
) -> Result<Json<ReleaseSheet>, ApiError> {
    Ok(Json(repo.release_sheet(id(path)?).await?))
}

/// Compare two distinct saved versions of one owned song in selection order.
#[utoipa::path(get, path = "/versions/{version_id}/compare/{other_id}",
    params(("version_id" = Uuid, Path), ("other_id" = Uuid, Path)),
    responses((status = 200, body = VersionComparison), (status = 400, body = ErrorResponse),
        (status = 401, body = ErrorResponse), (status = 404, body = ErrorResponse),
        (status = 409, body = ErrorResponse)), security(("bearerAuth" = [])))]
pub(super) async fn compare_versions(
    Session(repo): Session,
    path: Id<(Uuid, Uuid)>,
) -> Result<Json<VersionComparison>, ApiError> {
    let (a, b) = id(path)?;
    repo.compare_versions(a, b).await.map(Json).map_err(|error| match error {
        ComparisonError::SameVersion => ApiError::new(
            StatusCode::BAD_REQUEST, "same_version",
            "Choose two different versions. / 请选择两个不同版本。 / 請選擇兩個不同版本。",
        ),
        ComparisonError::DifferentSongs => ApiError::new(
            StatusCode::CONFLICT, "different_songs",
            "Choose versions of the same song. / 请选择同一首歌的版本。 / 請選擇同一首歌的版本。",
        ),
        ComparisonError::Database(error) => error.into(),
    })
}

/// Read saved lyrics for a same-song comparison. 只读对比本账号同一首歌的两个版本。
#[utoipa::path(get, path = "/versions/{version_id}/lyrics-diff/{other_id}",
    params(("version_id" = Uuid, Path), ("other_id" = Uuid, Path)),
    responses((status = 200, body = LyricPair), (status = 400, body = ErrorResponse),
        (status = 401, body = ErrorResponse), (status = 404, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
pub(super) async fn lyric_pair(
    Session(repo): Session,
    path: Id<(Uuid, Uuid)>,
) -> Result<Json<LyricPair>, ApiError> {
    let (a, b) = id(path)?;
    Ok(Json(repo.lyric_pair(a, b).await?))
}

/// Restore one saved lyric snapshot into a new child version. 恢复歌词但保留所有历史版本。
#[utoipa::path(post, path = "/versions/{version_id}/restore-lyrics",
    params(("version_id" = Uuid, Path)), request_body = RestoreLyrics,
    responses((status = 201, body = SongVersion), (status = 400, body = ErrorResponse),
        (status = 401, body = ErrorResponse), (status = 404, body = ErrorResponse),
        (status = 409, body = ErrorResponse)), security(("bearerAuth" = [])))]
pub(super) async fn restore_lyrics(
    Session(repo): Session,
    path: Id,
    payload: Payload<RestoreLyrics>,
) -> Result<(StatusCode, Json<SongVersion>), ApiError> {
    Ok((
        StatusCode::CREATED,
        Json(repo.restore_lyrics(id(path)?, body(payload)?).await?),
    ))
}

/// Musical fields and numbered chorus sections. 可继承的音乐字段及带原段序号的副歌。
#[utoipa::path(get, path = "/versions/{version_id}/reuse", params(("version_id" = Uuid, Path)),
    responses((status = 200, body = VersionReuse), (status = 400, body = ErrorResponse),
        (status = 401, body = ErrorResponse), (status = 404, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
pub(super) async fn reuse(
    Session(repo): Session,
    path: Id,
) -> Result<Json<VersionReuse>, ApiError> {
    Ok(Json(repo.version_reuse(id(path)?).await?))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::to_bytes;
    use quya_server::repository::Workspace;
    use serde_json::{Value, json};

    #[tokio::test]
    async fn lyric_analysis_handler_only_needs_an_editor_snapshot() {
        let session = || Session(Workspace::new(AppState::unconfigured().db, Uuid::nil()));
        let payload = |data| Ok(Json(serde_json::from_value(data).unwrap()));
        let response = analyze(session(), payload(json!({"sections":["光\n江"]})))
            .await
            .unwrap()
            .into_response();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
        let bytes = to_bytes(response.into_body(), 4096).await.unwrap();
        let report: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(report["lines"][1]["group"], 1);
        let Err(error) = analyze(session(), payload(json!({"sections":["..."]}))).await else {
            panic!("expected empty analysis rejection");
        };
        assert_eq!(error.into_response().status(), StatusCode::BAD_REQUEST);
    }
}
