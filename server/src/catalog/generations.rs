//! Saved drafts to mock previews / 从已保存的草稿生成模拟试听。
use axum::{
    Json, Router,
    extract::State,
    http::{StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use quya_server::{
    artifacts::ArtifactStore,
    credits::CreditError,
    domain::JobStatus,
    generations::{
        CancelQueuedGenerations, ComparisonCommand, DefaultProviderProfile, DeleteProviderProfile,
        DeletedProviderProfile, DuplicateProviderProfile, Generation, GenerationAttachment,
        GenerationBatch, GenerationError, GenerationHistory, GenerationQueue, GenerationReceipt,
        ProviderComparison, ProviderDrill, ProviderProfileCopy, ProviderProfiles,
        QueueCancellation, QueueRetry, RenameProviderProfile, ReorderGeneration,
        RetryFailedGenerations, RunDrill, SetQueuePause, SubmitGeneration,
    },
};

use super::Session;
use crate::input::{Id, Payload, body, id};
use crate::{ApiError, AppState, ErrorResponse};

pub(super) fn routes() -> Router<AppState> {
    Router::new()
        .route(
            "/drafts/{id}/provider-comparison",
            get(comparison).post(change_comparison),
        )
        .route("/providers/drill", get(drill).post(run_drill))
        .route("/provider-profiles", get(profiles))
        .route("/provider-profiles/default", post(set_default_profile))
        .route("/provider-profiles/copies", get(profile_copies))
        .route("/provider-profiles/duplicate", post(duplicate_profile))
        .route("/provider-profiles/rename", post(rename_profile))
        .route("/provider-profiles/delete", post(delete_profile))
        .route("/generations", post(submit))
        .route("/generations/queue", get(queue))
        .route("/generations/queue/pause", post(set_pause))
        .route("/generations/queue/cancel-all", post(cancel_all))
        .route("/generations/queue/retry-failed", post(retry_failed))
        .route("/generations/{id}/replay", post(replay))
        .route("/generations/{id}/cancel", post(cancel))
        .route("/generations/{id}/attachment", post(attachment))
        .route("/generations/{id}/priority", post(reorder))
        .route("/generations/{id}", get(detail))
        .route("/generations/{id}/audio", get(audio))
        .route("/songs/{song_id}/generations", get(history))
        .route("/songs/{song_id}/generations/batch", post(batch))
}

impl From<GenerationError> for ApiError {
    fn from(error: GenerationError) -> Self {
        match error {
            GenerationError::Database(e) => e.into(),
            GenerationError::InvalidProfileCopy => Self::bad_request(
                "Invalid profile copy number / 配置副本编号无效 / 設定副本編號無效",
            ),
            GenerationError::ProfileCopyNotFound => Self::new(
                StatusCode::NOT_FOUND,
                "profile_copy_not_found",
                "Profile copy not found in this account. / 当前账户下无此档位副本。 / 目前帳號下無此檔位副本。",
            ),
            GenerationError::InvalidProfileName => Self::bad_request(
                "Use 1–40 characters on one line after trimming. / 去掉首尾空白后请输入 1～40 个字符，限单行。 / 去除首尾空白後請輸入 1～40 個字元，限單行。",
            ),
            GenerationError::ProfileNameTaken => Self::new(
                StatusCode::CONFLICT,
                "profile_name_taken",
                "This name is already used or reserved. / 此名称已使用或为保留名称。 / 此名稱已使用或為保留名稱。",
            ),
            GenerationError::Invalid => {
                Self::bad_request("Invalid revision / 修订号无效 / 修訂號無效")
            }
            GenerationError::AttachmentConflict => Self::new(
                StatusCode::CONFLICT,
                "generation_attachment_conflict",
                "Another result is attached to this snapshot. / 此快照已挂载其他结果。 / 此快照已掛載其他結果。",
            ),
            GenerationError::InvalidBatch => Self::bad_request(
                "Invalid selection or credit confirmation / 任务选择或积分确认无效 / 任務選擇或積分確認無效",
            ),
            GenerationError::NotQueued => Self::new(
                StatusCode::CONFLICT,
                "generation_not_queued",
                "Only queued or running jobs can be cancelled / 仅可取消排队中或生成中的任务 / 僅可取消排隊中或生成中的任務",
            ),
            GenerationError::InvalidQueueVersion => {
                Self::bad_request("Invalid queue version / 队列版本无效 / 佇列版本無效")
            }
            GenerationError::InvalidResumeTime => Self::bad_request(
                "Resume time must be in the future and requires a pause. / 仅暂停时可指定未来的恢复时间。 / 僅暫停時可指定未來的恢復時間。",
            ),
            GenerationError::NotReorderable => Self::new(
                StatusCode::CONFLICT,
                "generation_not_reorderable",
                "Only queued jobs can be reprioritized / 仅可调整排队任务 / 僅可調整排隊任務",
            ),
            GenerationError::ComparisonConflict => Self::new(
                StatusCode::CONFLICT,
                "provider_comparison_conflict",
                "Refresh this comparison or reopen the latest draft. / 请刷新盲评或重新打开最新草稿。 / 請重新整理盲評或重新開啟最新草稿。",
            ),
            GenerationError::DrillConflict => Self::new(
                StatusCode::CONFLICT,
                "provider_drill_conflict",
                "Refresh the drill before switching. / 请刷新演练后再切换。 / 請重新整理演練後再切換。",
            ),
            GenerationError::QueueConflict => Self::new(
                StatusCode::CONFLICT,
                "generation_queue_conflict",
                "The generation queue changed. Refresh and try again. / 生成队列已变化，请刷新后重试。 / 生成佇列已變更，請重新整理後重試。",
            ),
            GenerationError::Changed => Self::new(
                StatusCode::CONFLICT,
                "generation_changed",
                "Reopen the latest draft / 请重新打开最新草稿",
            ),
            GenerationError::Credit(CreditError::InsufficientBalance) => Self::new(
                StatusCode::PAYMENT_REQUIRED,
                "insufficient_credits",
                "Not enough credits / 可用积分不足",
            ),
            GenerationError::ProjectBudget(error) => error.into(),
            _ => Self::internal(),
        }
    }
}

/// Read the caller's copies and optional default in one snapshot.
#[utoipa::path(get, path = "/provider-profiles",
    responses((status = 200, body = ProviderProfiles), (status = 401, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
pub(super) async fn profiles(Session(repo): Session) -> Result<Json<ProviderProfiles>, ApiError> {
    Ok(Json(repo.provider_profiles().await?))
}

/// Replace the caller's default for new previews with a built-in or an owned copy.
#[utoipa::path(post, path = "/provider-profiles/default", request_body = DefaultProviderProfile,
    responses((status = 200, body = DefaultProviderProfile), (status = 400, body = ErrorResponse),
        (status = 401, body = ErrorResponse), (status = 404, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
pub(super) async fn set_default_profile(
    Session(repo): Session,
    payload: Payload<DefaultProviderProfile>,
) -> Result<Json<DefaultProviderProfile>, ApiError> {
    Ok(Json(
        repo.set_default_provider_profile(body(payload)?).await?,
    ))
}

/// List the caller's saved copies. The three built-in profiles are always available.
#[utoipa::path(get, path = "/provider-profiles/copies",
    responses((status = 200, body = [ProviderProfileCopy]), (status = 401, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
pub(super) async fn profile_copies(
    Session(repo): Session,
) -> Result<Json<Vec<ProviderProfileCopy>>, ApiError> {
    Ok(Json(repo.provider_profile_copies().await?))
}

/// Copy a built-in profile or an existing copy in the caller's workspace.
#[utoipa::path(post, path = "/provider-profiles/duplicate", request_body = DuplicateProviderProfile,
    responses((status = 201, body = ProviderProfileCopy), (status = 400, body = ErrorResponse),
        (status = 401, body = ErrorResponse), (status = 404, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
pub(super) async fn duplicate_profile(
    Session(repo): Session,
    payload: Payload<DuplicateProviderProfile>,
) -> Result<(StatusCode, Json<ProviderProfileCopy>), ApiError> {
    Ok((
        StatusCode::CREATED,
        Json(repo.duplicate_provider_profile(body(payload)?).await?),
    ))
}

/// Change a private copy label. Submitted previews retain their original names.
#[utoipa::path(post, path = "/provider-profiles/rename", request_body = RenameProviderProfile,
    responses((status = 200, body = ProviderProfileCopy), (status = 400, body = ErrorResponse),
        (status = 401, body = ErrorResponse), (status = 404, body = ErrorResponse),
        (status = 409, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
pub(super) async fn rename_profile(
    Session(repo): Session,
    payload: Payload<RenameProviderProfile>,
) -> Result<Json<ProviderProfileCopy>, ApiError> {
    Ok(Json(repo.rename_provider_profile(body(payload)?).await?))
}

/// Delete a copy in the caller's account. Job snapshots are independent.
#[utoipa::path(post, path = "/provider-profiles/delete", request_body = DeleteProviderProfile,
    responses((status = 200, body = DeletedProviderProfile), (status = 400, body = ErrorResponse),
        (status = 401, body = ErrorResponse), (status = 404, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
pub(super) async fn delete_profile(
    Session(repo): Session,
    payload: Payload<DeleteProviderProfile>,
) -> Result<Json<DeletedProviderProfile>, ApiError> {
    Ok(Json(repo.delete_provider_profile(body(payload)?).await?))
}

/// Reserve 5 credits for a saved revision. 重复请求返回同一任务。
#[utoipa::path(post, path = "/generations", request_body = SubmitGeneration,
    responses((status = 202, body = Generation), (status = 400, body = ErrorResponse),
        (status = 401, body = ErrorResponse), (status = 402, body = ErrorResponse),
        (status = 404, body = ErrorResponse), (status = 409, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
pub(super) async fn submit(
    Session(repo): Session,
    payload: Payload<SubmitGeneration>,
) -> Result<(StatusCode, Json<Generation>), ApiError> {
    Ok((
        StatusCode::ACCEPTED,
        Json(repo.submit_generation(body(payload)?).await?),
    ))
}

/// Read the caller's dispatch state and preview counts across songs at one shared version.
#[utoipa::path(get, path = "/generations/queue",
    responses((status = 200, body = GenerationQueue), (status = 401, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
pub(super) async fn queue(Session(repo): Session) -> Result<Json<GenerationQueue>, ApiError> {
    Ok(Json(repo.generation_queue().await?))
}

/// Pause, replace the caller's resume time, or resume without interrupting running attempts.
#[utoipa::path(post, path = "/generations/queue/pause", request_body = SetQueuePause,
    responses((status = 200, body = GenerationQueue), (status = 400, body = ErrorResponse),
        (status = 401, body = ErrorResponse), (status = 409, body = ErrorResponse),
        (status = 500, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
pub(super) async fn set_pause(
    Session(repo): Session,
    payload: Payload<SetQueuePause>,
) -> Result<Json<GenerationQueue>, ApiError> {
    Ok(Json(repo.set_queue_pause(body(payload)?).await?))
}

/// Cancel and refund all of the caller's queued previews atomically at the supplied version.
#[utoipa::path(post, path = "/generations/queue/cancel-all", request_body = CancelQueuedGenerations,
    responses((status = 200, body = QueueCancellation), (status = 400, body = ErrorResponse),
        (status = 401, body = ErrorResponse), (status = 409, body = ErrorResponse),
        (status = 500, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
pub(super) async fn cancel_all(
    Session(repo): Session,
    payload: Payload<CancelQueuedGenerations>,
) -> Result<Json<QueueCancellation>, ApiError> {
    Ok(Json(repo.cancel_queued_generations(body(payload)?).await?))
}

/// Retry the caller's failed previews across songs, isolating each new reservation.
#[utoipa::path(post, path = "/generations/queue/retry-failed", request_body = RetryFailedGenerations,
    responses((status = 200, body = QueueRetry), (status = 400, body = ErrorResponse),
        (status = 401, body = ErrorResponse), (status = 409, body = ErrorResponse),
        (status = 500, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
pub(super) async fn retry_failed(
    Session(repo): Session,
    payload: Payload<RetryFailedGenerations>,
) -> Result<Json<QueueRetry>, ApiError> {
    Ok(Json(repo.retry_failed_generations(body(payload)?).await?))
}

/// Preview selected jobs or confirm the quoted credits for each job, in order.
#[utoipa::path(post, path = "/songs/{song_id}/generations/batch",
    params(("song_id" = Uuid, Path)), request_body = GenerationBatch,
    responses((status = 200, body = GenerationReceipt), (status = 400, body = ErrorResponse),
        (status = 401, body = ErrorResponse), (status = 409, body = ErrorResponse),
        (status = 500, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
pub(super) async fn batch(
    Session(repo): Session,
    path: Id,
    payload: Payload<GenerationBatch>,
) -> Result<Json<GenerationReceipt>, ApiError> {
    Ok(Json(
        repo.generation_batch(id(path)?, body(payload)?).await?,
    ))
}

/// Attach or detach a completed result on its source snapshot. 挂载或撤销挂载。掛載或復原掛載。
#[utoipa::path(post, path = "/generations/{id}/attachment", params(("id" = Uuid, Path)),
    request_body = GenerationAttachment,
    responses((status = 200, body = Generation), (status = 400, body = ErrorResponse),
        (status = 401, body = ErrorResponse), (status = 404, body = ErrorResponse),
        (status = 409, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
pub(super) async fn attachment(
    Session(repo): Session,
    path: Id,
    payload: Payload<GenerationAttachment>,
) -> Result<Json<Generation>, ApiError> {
    Ok(Json(
        repo.set_generation_attachment(id(path)?, body(payload)?)
            .await?,
    ))
}

/// Cancel a queued or running preview and refund its hold. Repeating a cancellation is safe.
#[utoipa::path(post, path = "/generations/{id}/cancel", params(("id" = Uuid, Path)),
    responses((status = 200, body = Generation), (status = 401, body = ErrorResponse),
        (status = 404, body = ErrorResponse), (status = 409, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
pub(super) async fn cancel(Session(repo): Session, path: Id) -> Result<Json<Generation>, ApiError> {
    Ok(Json(repo.cancel_generation(id(path)?).await?))
}

/// Raise/lower swap adjacent owned preview slots. Up/down/top use shared order.
/// All moves require the caller's queued preview and a current snapshot version.
#[utoipa::path(post, path = "/generations/{id}/priority", params(("id" = Uuid, Path)),
    request_body = ReorderGeneration,
    responses((status = 200, body = Generation), (status = 400, body = ErrorResponse),
        (status = 401, body = ErrorResponse), (status = 404, body = ErrorResponse),
        (status = 409, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
pub(super) async fn reorder(
    Session(repo): Session,
    path: Id,
    payload: Payload<ReorderGeneration>,
) -> Result<Json<Generation>, ApiError> {
    Ok(Json(
        repo.reorder_generation(id(path)?, body(payload)?).await?,
    ))
}

/// Retry or replay a saved generation with its server-side parameter snapshot.
#[utoipa::path(post, path = "/generations/{id}/replay", params(("id" = Uuid, Path)),
    responses((status = 202, body = Generation), (status = 401, body = ErrorResponse),
        (status = 404, body = ErrorResponse), (status = 402, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
pub(super) async fn replay(
    Session(repo): Session,
    path: Id,
) -> Result<(StatusCode, Json<Generation>), ApiError> {
    Ok((
        StatusCode::ACCEPTED,
        Json(repo.replay_generation(id(path)?).await?),
    ))
}

/// List this account's generation snapshots for one owned song.
#[utoipa::path(get, path = "/songs/{song_id}/generations", params(("song_id" = Uuid, Path)),
    responses((status = 200, body = [GenerationHistory]), (status = 401, body = ErrorResponse),
        (status = 404, body = ErrorResponse)), security(("bearerAuth" = [])))]
pub(super) async fn history(
    Session(repo): Session,
    path: Id,
) -> Result<Json<Vec<GenerationHistory>>, ApiError> {
    Ok(Json(repo.generation_history(id(path)?).await?))
}

/// Read progress and the linked version. 查看进度和对应版本。
#[utoipa::path(get, path = "/generations/{id}", params(("id" = Uuid, Path)),
    responses((status = 200, body = Generation), (status = 401, body = ErrorResponse),
        (status = 404, body = ErrorResponse)), security(("bearerAuth" = [])))]
pub(super) async fn detail(Session(repo): Session, path: Id) -> Result<Json<Generation>, ApiError> {
    Ok(Json(repo.generation(id(path)?).await?))
}

/// Only the owner can read the committed attempt. 仅本人可读取已成功的试听文件。
#[utoipa::path(get, path = "/generations/{id}/audio", params(("id" = Uuid, Path)),
    responses((status = 200, body = Vec<u8>, content_type = "audio/wav"),
        (status = 401, body = ErrorResponse), (status = 404, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
pub(super) async fn audio(
    Session(repo): Session,
    State(state): State<AppState>,
    path: Id,
) -> Result<Response, ApiError> {
    let job = repo.generation(id(path)?).await?;
    if job.status != JobStatus::Succeeded || job.version_id.is_none() {
        return Err(ApiError::not_found());
    }
    let bytes = state
        .artifacts
        .read(job.id, job.attempts)
        .await
        .map_err(|_| ApiError::internal())?;
    Ok((
        [
            (header::CONTENT_TYPE, "audio/wav"),
            (header::CACHE_CONTROL, "private, no-store"),
        ],
        bytes,
    )
        .into_response())
}

/// Resume the current draft revision's anonymous pair or its confirmed result.
#[utoipa::path(get, path="/drafts/{id}/provider-comparison", params(("id" = Uuid, Path)),
    responses((status=200, body=ProviderComparison), (status=401, body=ErrorResponse),
        (status=404, body=ErrorResponse)), security(("bearerAuth"=[])))]
pub(super) async fn comparison(
    Session(repo): Session,
    path: Id,
) -> Result<Json<ProviderComparison>, ApiError> {
    Ok(Json(repo.provider_comparison(id(path)?, None).await?))
}

/// Start a local round, vote by position, tie or undo the latest vote.
#[utoipa::path(post, path="/drafts/{id}/provider-comparison", params(("id" = Uuid, Path)),
    request_body=ComparisonCommand, responses((status=200, body=ProviderComparison),
        (status=400, body=ErrorResponse), (status=401, body=ErrorResponse),
        (status=404, body=ErrorResponse), (status=409, body=ErrorResponse)), security(("bearerAuth"=[])))]
pub(super) async fn change_comparison(
    Session(repo): Session,
    path: Id,
    payload: Payload<ComparisonCommand>,
) -> Result<Json<ProviderComparison>, ApiError> {
    Ok(Json(
        repo.provider_comparison(id(path)?, Some(body(payload)?))
            .await?,
    ))
}

/// Read the current account's recent mock checks and previews.
#[utoipa::path(get, path="/providers/drill",
    responses((status=200, body=ProviderDrill), (status=401, body=ErrorResponse)),
    security(("bearerAuth"=[])))]
pub(super) async fn drill(Session(repo): Session) -> Result<Json<ProviderDrill>, ApiError> {
    Ok(Json(repo.provider_drill(None).await?))
}

/// Probe both local providers and atomically record the routing decision.
#[utoipa::path(post, path="/providers/drill", request_body=RunDrill,
    responses((status=200, body=ProviderDrill), (status=400, body=ErrorResponse),
        (status=401, body=ErrorResponse), (status=409, body=ErrorResponse)),
    security(("bearerAuth"=[])))]
pub(super) async fn run_drill(
    Session(repo): Session,
    payload: Payload<RunDrill>,
) -> Result<Json<ProviderDrill>, ApiError> {
    Ok(Json(repo.provider_drill(Some(body(payload)?)).await?))
}
