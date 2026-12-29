//! Shared JSON object, UUID path and pagination validation.
use std::{fmt, marker::PhantomData};

use axum::{
    Json,
    extract::{
        Path, Query,
        rejection::{JsonRejection, PathRejection, QueryRejection},
    },
};
use quya_server::repository::Page;
use serde::{
    Deserialize, Deserializer,
    de::{MapAccess, Visitor, value::MapAccessDeserializer},
};
use utoipa::IntoParams;
use uuid::Uuid;

use crate::ApiError;

pub(super) type Id<T = Uuid> = Result<Path<T>, PathRejection>;
// Derived structs also accept positional sequences. Require an object at the
// boundary and forward its entries directly so duplicate fields still fail.
pub(super) struct JsonObject<T>(T);

impl<'de, T: Deserialize<'de>> Deserialize<'de> for JsonObject<T> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct ObjectVisitor<T>(PhantomData<T>);

        impl<'de, T: Deserialize<'de>> Visitor<'de> for ObjectVisitor<T> {
            type Value = JsonObject<T>;

            fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                formatter.write_str("a JSON object")
            }

            fn visit_map<M: MapAccess<'de>>(self, map: M) -> Result<Self::Value, M::Error> {
                T::deserialize(MapAccessDeserializer::new(map)).map(JsonObject)
            }
        }

        deserializer.deserialize_map(ObjectVisitor(PhantomData))
    }
}

pub(super) type Payload<T> = Result<Json<JsonObject<T>>, JsonRejection>;
pub(super) type ListQuery<T = Pagination> = Result<Query<T>, QueryRejection>;

pub(super) fn id<T>(path: Id<T>) -> Result<T, ApiError> {
    path.map(|Path(value)| value)
        .map_err(|_| ApiError::bad_request("资源 ID 应为 UUID"))
}

pub(super) fn body<T>(payload: Payload<T>) -> Result<T, ApiError> {
    payload
        .map(|Json(JsonObject(value))| value)
        .map_err(|_| ApiError::bad_request("请求体无效"))
}

#[derive(Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
#[serde(deny_unknown_fields)]
pub(super) struct Pagination {
    #[param(minimum = 1, maximum = 100, default = 50)]
    limit: Option<u32>,
    #[param(minimum = 0, default = 0)]
    offset: Option<u32>,
}

pub(super) fn page(query: ListQuery) -> Result<Page, ApiError> {
    let Query(options) = query.map_err(|_| ApiError::bad_request("分页参数无效"))?;
    pagination(options.limit, options.offset)
}

pub(super) fn pagination(limit: Option<u32>, offset: Option<u32>) -> Result<Page, ApiError> {
    Page::new(limit.unwrap_or(50), offset.unwrap_or(0))
        .ok_or_else(|| ApiError::bad_request("limit 应为 1 到 100"))
}
