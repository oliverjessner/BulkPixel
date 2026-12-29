use std::{fs, path::PathBuf, time::Duration};

use rusqlite::{params, Connection, Error as SqlError, OptionalExtension, TransactionBehavior};
use tauri::{AppHandle, Manager};
use thiserror::Error;

use crate::crop::Crop;
use crate::models::{
    ConversionPreset, ConversionStatistics, ConversionSummary, ExportFormat, SavePresetRequest,
    Transform,
};

const DATABASE_FILE: &str = "presets.sqlite3";
const APP_DATA_DIR_NAME: &str = "com.oli.bulkpixel";
const VALID_FORMATS: &[&str] = &["jpeg", "png", "webp", "avif"];
const VALID_RESIZE_MODES: &[&str] = &["none", "width", "height"];
const VALID_FILENAME_MODES: &[&str] = &["prefix", "postfix"];
const CREATE_PRESETS_TABLE_SQL: &str = "
    CREATE TABLE IF NOT EXISTS presets (
        id INTEGER PRIMARY KEY AUTOINCREMENT,

        name TEXT NOT NULL UNIQUE
            CHECK (length(trim(name)) > 3),

        format TEXT NOT NULL
            CHECK (format IN ('png', 'jpeg', 'avif', 'webp')),

        resize_mode TEXT NOT NULL,

        width INTEGER
            CHECK (width IS NULL OR width BETWEEN 1 AND 9999),

        height INTEGER
            CHECK (height IS NULL OR height BETWEEN 1 AND 9999),

        quality INTEGER NOT NULL
            CHECK (quality BETWEEN 1 AND 100),

        filename_component TEXT NOT NULL DEFAULT '',

        filename_mode TEXT NOT NULL,

        output_directory TEXT NOT NULL
            CHECK (length(trim(output_directory)) > 0),

        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
";
const CREATE_STATISTICS_TABLE_SQL: &str = "
    CREATE TABLE IF NOT EXISTS statistics (
        id INTEGER PRIMARY KEY CHECK (id = 1),

        amount INTEGER GENERATED ALWAYS AS (
            webp + avif + jpeg + png
        ) STORED,

        cli_uses INTEGER NOT NULL DEFAULT 0
            CHECK (cli_uses >= 0),

        watched_folder_conversions INTEGER NOT NULL DEFAULT 0
            CHECK (watched_folder_conversions >= 0),

        webp INTEGER NOT NULL DEFAULT 0
            CHECK (webp >= 0),

        avif INTEGER NOT NULL DEFAULT 0
            CHECK (avif >= 0),

        jpeg INTEGER NOT NULL DEFAULT 0
            CHECK (jpeg >= 0),

        png INTEGER NOT NULL DEFAULT 0
            CHECK (png >= 0),

        input_bytes INTEGER NOT NULL DEFAULT 0 CHECK (input_bytes >= 0),
        output_bytes INTEGER NOT NULL DEFAULT 0 CHECK (output_bytes >= 0),
        processing_time_ms INTEGER NOT NULL DEFAULT 0
            CHECK (processing_time_ms >= 0),

        saved_bytes INTEGER GENERATED ALWAYS AS (
            CASE
                WHEN input_bytes > output_bytes THEN input_bytes - output_bytes
                ELSE 0
            END
        ) STORED,

        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        last_conversion_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
";
const CREATE_MAGIC_DIRECTORIES_TABLE_SQL: &str = "
    CREATE TABLE IF NOT EXISTS magic_directories (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL DEFAULT 'Watched Folder'
            CHECK (length(trim(name)) > 0),
        path TEXT NOT NULL UNIQUE
            CHECK (length(trim(path)) > 0),
        enabled INTEGER NOT NULL DEFAULT 1
            CHECK (enabled IN (0, 1)),
        overwrite INTEGER NOT NULL DEFAULT 0
            CHECK (overwrite IN (0, 1)),
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
";

const CREATE_MAGIC_DIRECTORY_FORMATS_TABLE_SQL: &str = "
    CREATE TABLE IF NOT EXISTS magic_directory_formats (
        magic_directory_id INTEGER NOT NULL,
        format TEXT NOT NULL
            CHECK (format IN ('svg', 'jpeg', 'png', 'webp', 'avif', 'heic', 'tiff', 'gif', 'jxl', 'jp2', 'ico')),
        PRIMARY KEY (magic_directory_id, format),
        FOREIGN KEY (magic_directory_id) REFERENCES magic_directories(id) ON DELETE CASCADE
    );
";
const CREATE_MAGIC_DIRECTORY_PRESETS_TABLE_SQL: &str = "
    CREATE TABLE IF NOT EXISTS magic_directory_presets (
        magic_directory_id INTEGER NOT NULL,
        preset_id INTEGER NOT NULL,
        position INTEGER NOT NULL CHECK (position >= 0),
        PRIMARY KEY (magic_directory_id, preset_id),
        UNIQUE (magic_directory_id, position),
        FOREIGN KEY (magic_directory_id) REFERENCES magic_directories(id) ON DELETE CASCADE,
        FOREIGN KEY (preset_id) REFERENCES presets(id) ON DELETE CASCADE
    );
";

#[derive(Debug, Error)]
pub enum PresetError {
    #[error("Preset storage error: {0}")]
    Storage(String),
    #[error("Preset database error: {0}")]
    Database(#[from] SqlError),
    #[error("{0}")]
    Validation(String),
}

pub fn list_presets(app: &AppHandle) -> Result<Vec<ConversionPreset>, PresetError> {
    let connection = open_connection(app)?;
    list_presets_with_connection(&connection)
}

pub fn list_presets_for_cli() -> Result<Vec<ConversionPreset>, PresetError> {
    let connection = open_cli_connection()?;
    list_presets_with_connection(&connection)
}

fn list_presets_with_connection(
    connection: &Connection,
) -> Result<Vec<ConversionPreset>, PresetError> {
    let mut statement = connection.prepare(
        "SELECT id, name, format, resize_mode, width, height, quality, filename_component,
                filename_mode, output_directory, created_at, updated_at, transform, crop
         FROM presets
         ORDER BY lower(name) ASC, id ASC",
    )?;

    let presets = statement
        .query_map([], map_preset_row)?
        .collect::<Result<Vec<_>, _>>()?;

    Ok(presets)
}

pub fn save_preset(
    app: &AppHandle,
    request: SavePresetRequest,
) -> Result<ConversionPreset, PresetError> {
    let connection = open_connection(app)?;
    save_preset_with_connection(&connection, request)
}

pub fn save_preset_for_cli(request: SavePresetRequest) -> Result<ConversionPreset, PresetError> {
    let connection = open_cli_connection()?;
    save_preset_with_connection(&connection, request)
}

fn save_preset_with_connection(
    connection: &Connection,
    mut request: SavePresetRequest,
) -> Result<ConversionPreset, PresetError> {
    normalize_request(&mut request);
    validate_request(&request)?;
    let crop = serde_json::to_string(&request.crop)
        .map_err(|error| PresetError::Storage(error.to_string()))?;

    match request.id {
        Some(id) => {
            let changed = connection.execute(
                "UPDATE presets
                 SET name = ?1,
                     format = ?2,
                     resize_mode = ?3,
                     width = ?4,
                     height = ?5,
                     quality = ?6,
                     filename_component = ?7,
                     filename_mode = ?8,
                     output_directory = ?9,
                     transform = ?10,
                     crop = ?11,
                     updated_at = CURRENT_TIMESTAMP
                 WHERE id = ?12",
                params![
                    request.name,
                    request.format,
                    request.resize_mode,
                    request.width,
                    request.height,
                    request.quality,
                    request.filename_component,
                    request.filename_mode,
                    request.output_directory,
                    request.transform.as_str(),
                    crop,
                    id,
                ],
            )?;

            if changed == 0 {
                return Err(PresetError::Validation("Preset not found.".into()));
            }

            get_preset(connection, id)
        }
        None => {
            connection.execute(
                "INSERT INTO presets (
                    name, format, resize_mode, width, height, quality, filename_component,
                    filename_mode, output_directory, transform, crop
                 )
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
                params![
                    request.name,
                    request.format,
                    request.resize_mode,
                    request.width,
                    request.height,
                    request.quality,
                    request.filename_component,
                    request.filename_mode,
                    request.output_directory,
                    request.transform.as_str(),
                    crop,
                ],
            )?;

            get_preset(connection, connection.last_insert_rowid())
        }
    }
}

pub fn delete_preset(app: &AppHandle, id: i64) -> Result<(), PresetError> {
    let connection = open_connection(app)?;
    delete_preset_with_connection(&connection, id)
}

pub fn delete_preset_by_name_for_cli(name: &str) -> Result<(), PresetError> {
    let connection = open_cli_connection()?;
    let preset = get_preset_by_name(&connection, name)?;
    delete_preset_with_connection(&connection, preset.id)
}

fn delete_preset_with_connection(connection: &Connection, id: i64) -> Result<(), PresetError> {
    let changed = connection.execute("DELETE FROM presets WHERE id = ?1", params![id])?;

    if changed == 0 {
        return Err(PresetError::Validation("Preset not found.".into()));
    }

    Ok(())
}

pub fn find_preset_by_name_for_cli(name: &str) -> Result<ConversionPreset, PresetError> {
    let connection = open_cli_connection()?;
    get_preset_by_name(&connection, name)
}

pub fn get_presets_by_ids(
    app: &AppHandle,
    ids: &[i64],
) -> Result<Vec<ConversionPreset>, PresetError> {
    let connection = open_connection(app)?;
    get_presets_by_ids_with_connection(&connection, ids)
}

pub(crate) fn get_presets_by_ids_with_connection(
    connection: &Connection,
    ids: &[i64],
) -> Result<Vec<ConversionPreset>, PresetError> {
    ids.iter().map(|id| get_preset(connection, *id)).collect()
}

pub fn record_conversion_statistics(
    app: &AppHandle,
    format: &ExportFormat,
    summary: &ConversionSummary,
    processing_time_ms: u128,
) -> Result<(), PresetError> {
    let connection = open_connection(app)?;
    record_conversion_statistics_with_connection(&connection, format, summary, processing_time_ms)
}

pub fn record_conversion_statistics_for_cli(
    format: &ExportFormat,
    summary: &ConversionSummary,
    processing_time_ms: u128,
) -> Result<(), PresetError> {
    let connection = open_cli_connection()?;
    record_conversion_statistics_with_connection(&connection, format, summary, processing_time_ms)
}

pub fn record_cli_usage_for_cli() -> Result<(), PresetError> {
    let connection = open_cli_connection()?;
    record_cli_usage_with_connection(&connection)
}

pub fn record_watched_folder_conversions(
    app: &AppHandle,
    conversion_count: usize,
) -> Result<(), PresetError> {
    if conversion_count == 0 {
        return Ok(());
    }

    let connection = open_connection(app)?;
    record_watched_folder_conversions_with_connection(&connection, conversion_count)
}

fn record_cli_usage_with_connection(connection: &Connection) -> Result<(), PresetError> {
    connection.execute(
        "UPDATE statistics SET cli_uses = cli_uses + 1 WHERE id = 1",
        [],
    )?;
    Ok(())
}

fn record_watched_folder_conversions_with_connection(
    connection: &Connection,
    conversion_count: usize,
) -> Result<(), PresetError> {
    connection.execute(
        "UPDATE statistics
         SET watched_folder_conversions = watched_folder_conversions + ?1
         WHERE id = 1",
        params![saturating_i64_from_usize(conversion_count)],
    )?;
    Ok(())
}

fn record_conversion_statistics_with_connection(
    connection: &Connection,
    format: &ExportFormat,
    summary: &ConversionSummary,
    processing_time_ms: u128,
) -> Result<(), PresetError> {
    if summary.success_count == 0 {
        return Ok(());
    }

    let format_column = statistics_format_column(format);
    let success_count = saturating_i64_from_usize(summary.success_count);
    let input_bytes = saturating_i64_from_u64(summary.total_original_size);
    let output_bytes = saturating_i64_from_u64(summary.total_converted_size);
    let processing_time_ms = saturating_i64_from_u128(processing_time_ms);

    let statement = format!(
        "UPDATE statistics
         SET {format_column} = {format_column} + ?1,
             input_bytes = input_bytes + ?2,
             output_bytes = output_bytes + ?3,
             processing_time_ms = processing_time_ms + ?4,
             last_conversion_at = CURRENT_TIMESTAMP
         WHERE id = 1",
    );

    connection.execute(
        &statement,
        params![success_count, input_bytes, output_bytes, processing_time_ms],
    )?;

    Ok(())
}

pub fn load_statistics(app: &AppHandle) -> Result<ConversionStatistics, PresetError> {
    let connection = open_connection(app)?;
    load_statistics_with_connection(&connection)
}

pub fn load_statistics_for_cli() -> Result<ConversionStatistics, PresetError> {
    let connection = open_cli_connection()?;
    load_statistics_with_connection(&connection)
}

fn load_statistics_with_connection(
    connection: &Connection,
) -> Result<ConversionStatistics, PresetError> {
    connection
        .query_row(
            "SELECT amount, cli_uses, watched_folder_conversions,
                    webp, avif, jpeg, png, input_bytes, output_bytes,
                    processing_time_ms, saved_bytes, created_at, last_conversion_at
             FROM statistics
             WHERE id = 1",
            [],
            |row| {
                let amount: i64 = row.get(0)?;
                let cli_uses: i64 = row.get(1)?;
                let watched_folder_conversions: i64 = row.get(2)?;
                Ok(ConversionStatistics {
                    amount,
                    cli_uses,
                    ui_uses: amount
                        .saturating_sub(cli_uses)
                        .saturating_sub(watched_folder_conversions)
                        .max(0),
                    watched_folder_conversions,
                    webp: row.get(3)?,
                    avif: row.get(4)?,
                    jpeg: row.get(5)?,
                    png: row.get(6)?,
                    input_bytes: row.get(7)?,
                    output_bytes: row.get(8)?,
                    processing_time_ms: row.get(9)?,
                    saved_bytes: row.get(10)?,
                    created_at: row.get(11)?,
                    last_conversion_at: row.get(12)?,
                })
            },
        )
        .map_err(PresetError::from)
}

pub(crate) fn open_connection(app: &AppHandle) -> Result<Connection, PresetError> {
    let database_path = database_path(app)?;
    let mut connection = Connection::open(database_path)?;
    connection.busy_timeout(Duration::from_secs(5))?;
    initialize_schema(&mut connection)?;
    Ok(connection)
}

pub(crate) fn open_cli_connection() -> Result<Connection, PresetError> {
    let database_path = cli_database_path()?;
    let mut connection = Connection::open(database_path)?;
    connection.busy_timeout(Duration::from_secs(5))?;
    initialize_schema(&mut connection)?;
    Ok(connection)
}

fn database_path(app: &AppHandle) -> Result<PathBuf, PresetError> {
    let directory = app
        .path()
        .app_data_dir()
        .map_err(|error| PresetError::Storage(error.to_string()))?;
    database_path_from_directory(directory)
}

fn cli_database_path() -> Result<PathBuf, PresetError> {
    let directory = dirs::data_dir()
        .ok_or_else(|| PresetError::Storage("Unable to resolve the data directory.".into()))?
        .join(APP_DATA_DIR_NAME);
    database_path_from_directory(directory)
}

fn database_path_from_directory(directory: PathBuf) -> Result<PathBuf, PresetError> {
    fs::create_dir_all(&directory).map_err(|error| PresetError::Storage(error.to_string()))?;
    Ok(directory.join(DATABASE_FILE))
}

pub(crate) fn initialize_schema(connection: &mut Connection) -> Result<(), PresetError> {
    connection.execute_batch("PRAGMA foreign_keys = ON;")?;
    let existing_schema: Option<String> = connection
        .query_row(
            "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'presets'",
            [],
            |row| row.get(0),
        )
        .optional()?;

    match existing_schema {
        Some(schema) if schema.contains("CHECK (length(trim(name)) > 3)") => {}
        Some(_) => rebuild_presets_table(connection)?,
        None => connection.execute_batch(CREATE_PRESETS_TABLE_SQL)?,
    }

    migrate_preset_settings(connection)?;
    initialize_statistics_schema(connection)?;
    connection.execute_batch(CREATE_MAGIC_DIRECTORIES_TABLE_SQL)?;
    migrate_magic_directories_schema(connection)?;
    connection.execute_batch(CREATE_MAGIC_DIRECTORY_FORMATS_TABLE_SQL)?;
    connection.execute_batch(CREATE_MAGIC_DIRECTORY_PRESETS_TABLE_SQL)?;
    migrate_magic_directory_formats_schema(connection)?;
    migrate_magic_directory_presets_schema(connection)?;

    Ok(())
}

fn migrate_preset_settings(connection: &mut Connection) -> Result<(), PresetError> {
    let has_column = |db: &Connection, name: &str| {
        db.query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info('presets') WHERE name = ?1)",
            [name],
            |row| row.get::<_, bool>(0),
        )
    };
    if has_column(connection, "transform")? && has_column(connection, "crop")? {
        return Ok(());
    }

    // Both the app and CLI can open the same database for the first time.
    // Check again under the write lock and leave IDs and foreign keys intact.
    let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    if !has_column(&transaction, "transform")? {
        transaction.execute(
            "ALTER TABLE presets ADD COLUMN transform TEXT NOT NULL DEFAULT 'identity'
             CHECK (transform IN ('identity', 'rotate90', 'rotate180', 'rotate270',
                                  'flipHorizontal', 'flipVertical', 'transpose', 'transverse'))",
            [],
        )?;
    }
    if !has_column(&transaction, "crop")? {
        transaction.execute(
            r#"ALTER TABLE presets ADD COLUMN crop TEXT NOT NULL DEFAULT '{"mode":"original"}'
               CHECK (json_valid(crop))"#,
            [],
        )?;
    }
    transaction.commit()?;
    Ok(())
}

fn migrate_magic_directories_schema(connection: &Connection) -> Result<(), PresetError> {
    let mut statement = connection.prepare("PRAGMA table_info(magic_directories)")?;
    let columns = statement
        .query_map([], |row| row.get::<_, String>(1))?
        .collect::<Result<Vec<_>, _>>()?;
    drop(statement);

    if !columns.iter().any(|column| column == "name") {
        connection.execute(
            "ALTER TABLE magic_directories
             ADD COLUMN name TEXT NOT NULL DEFAULT 'Watched Folder'
             CHECK (length(trim(name)) > 0)",
            [],
        )?;
        connection.execute(
            "UPDATE magic_directories SET name = 'Watched Folder ' || id",
            [],
        )?;
    }

    if !columns.iter().any(|column| column == "overwrite") {
        connection.execute(
            "ALTER TABLE magic_directories
             ADD COLUMN overwrite INTEGER NOT NULL DEFAULT 0
             CHECK (overwrite IN (0, 1))",
            [],
        )?;
    }

    Ok(())
}

fn migrate_magic_directory_formats_schema(connection: &mut Connection) -> Result<(), PresetError> {
    let schema: Option<String> = connection
        .query_row(
            "SELECT sql FROM sqlite_master
             WHERE type = 'table' AND name = 'magic_directory_formats'",
            [],
            |row| row.get(0),
        )
        .optional()?;

    if schema.as_deref().is_some_and(|sql| {
        [
            "'jpeg'", "'heic'", "'tiff'", "'gif'", "'jxl'", "'jp2'", "'ico'",
        ]
        .iter()
        .all(|format| sql.contains(format))
    }) {
        return Ok(());
    }

    let transaction = connection.transaction()?;
    transaction.execute_batch(
        "ALTER TABLE magic_directory_formats RENAME TO magic_directory_formats_legacy;",
    )?;
    transaction.execute_batch(CREATE_MAGIC_DIRECTORY_FORMATS_TABLE_SQL)?;
    transaction.execute(
        "INSERT INTO magic_directory_formats (magic_directory_id, format)
         SELECT magic_directory_id, format FROM magic_directory_formats_legacy",
        [],
    )?;
    transaction.execute_batch("DROP TABLE magic_directory_formats_legacy;")?;
    transaction.commit()?;

    Ok(())
}

fn migrate_magic_directory_presets_schema(connection: &mut Connection) -> Result<(), PresetError> {
    let mut statement = connection.prepare("PRAGMA table_info(magic_directory_presets)")?;
    let columns = statement
        .query_map([], |row| row.get::<_, String>(1))?
        .collect::<Result<Vec<_>, _>>()?;
    drop(statement);

    if columns.iter().any(|column| column == "position") {
        return Ok(());
    }

    let transaction = connection.transaction()?;
    transaction.execute_batch(
        "ALTER TABLE magic_directory_presets RENAME TO magic_directory_presets_legacy;",
    )?;
    transaction.execute_batch(CREATE_MAGIC_DIRECTORY_PRESETS_TABLE_SQL)?;
    transaction.execute(
        "INSERT INTO magic_directory_presets (magic_directory_id, preset_id, position)
         SELECT
            magic_directory_id,
            preset_id,
            ROW_NUMBER() OVER (
                PARTITION BY magic_directory_id
                ORDER BY preset_id ASC
            ) - 1
         FROM magic_directory_presets_legacy",
        [],
    )?;
    transaction.execute_batch("DROP TABLE magic_directory_presets_legacy;")?;
    transaction.commit()?;

    Ok(())
}

fn initialize_statistics_schema(connection: &Connection) -> Result<(), PresetError> {
    connection.execute_batch(CREATE_STATISTICS_TABLE_SQL)?;

    let mut statement = connection.prepare("PRAGMA table_info(statistics)")?;
    let columns = statement
        .query_map([], |row| row.get::<_, String>(1))?
        .collect::<Result<Vec<_>, _>>()?;
    drop(statement);

    if !columns.iter().any(|column| column == "cli_uses") {
        connection.execute(
            "ALTER TABLE statistics
             ADD COLUMN cli_uses INTEGER NOT NULL DEFAULT 0 CHECK (cli_uses >= 0)",
            [],
        )?;
    }

    if !columns
        .iter()
        .any(|column| column == "watched_folder_conversions")
    {
        connection.execute(
            "ALTER TABLE statistics
             ADD COLUMN watched_folder_conversions INTEGER NOT NULL DEFAULT 0
             CHECK (watched_folder_conversions >= 0)",
            [],
        )?;
    }

    connection.execute("INSERT OR IGNORE INTO statistics (id) VALUES (1)", [])?;
    Ok(())
}

fn rebuild_presets_table(connection: &mut Connection) -> Result<(), PresetError> {
    let transaction = connection.transaction()?;
    transaction.execute_batch("ALTER TABLE presets RENAME TO presets_legacy;")?;
    transaction.execute_batch(CREATE_PRESETS_TABLE_SQL)?;
    transaction.execute(
        "INSERT OR IGNORE INTO presets (
            id, name, format, resize_mode, width, height, quality, filename_component,
            filename_mode, output_directory, created_at, updated_at
         )
         SELECT
            id,
            trim(name),
            lower(format),
            resize_mode,
            width,
            height,
            quality,
            COALESCE(filename_component, ''),
            filename_mode,
            trim(output_directory),
            COALESCE(created_at, CURRENT_TIMESTAMP),
            COALESCE(updated_at, CURRENT_TIMESTAMP)
         FROM presets_legacy
         WHERE length(trim(name)) > 3
            AND lower(format) IN ('png', 'jpeg', 'avif', 'webp')
            AND resize_mode IN ('none', 'width', 'height')
            AND (width IS NULL OR width BETWEEN 1 AND 9999)
            AND (height IS NULL OR height BETWEEN 1 AND 9999)
            AND quality BETWEEN 1 AND 100
            AND filename_mode IN ('prefix', 'postfix')
            AND length(trim(output_directory)) > 0",
        [],
    )?;
    transaction.execute_batch("DROP TABLE presets_legacy;")?;
    transaction.commit()?;

    Ok(())
}

fn get_preset(connection: &Connection, id: i64) -> Result<ConversionPreset, PresetError> {
    connection
        .query_row(
            "SELECT id, name, format, resize_mode, width, height, quality, filename_component,
                    filename_mode, output_directory, created_at, updated_at, transform, crop
             FROM presets
             WHERE id = ?1",
            params![id],
            map_preset_row,
        )
        .optional()?
        .ok_or_else(|| PresetError::Validation("Preset not found.".into()))
}

fn get_preset_by_name(
    connection: &Connection,
    name: &str,
) -> Result<ConversionPreset, PresetError> {
    let normalized_name = name.trim();
    connection
        .query_row(
            "SELECT id, name, format, resize_mode, width, height, quality, filename_component,
                    filename_mode, output_directory, created_at, updated_at, transform, crop
             FROM presets
             WHERE lower(name) = lower(?1)
             LIMIT 1",
            params![normalized_name],
            map_preset_row,
        )
        .optional()?
        .ok_or_else(|| PresetError::Validation(format!("Preset not found: {normalized_name}")))
}

fn map_preset_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<ConversionPreset> {
    let width: Option<i64> = row.get(4)?;
    let height: Option<i64> = row.get(5)?;
    let quality: i64 = row.get(6)?;
    let invalid_crop = |reason: String| {
        SqlError::FromSqlConversionFailure(
            13,
            rusqlite::types::Type::Text,
            format!("Invalid preset crop: {reason}").into(),
        )
    };
    let crop: Crop = serde_json::from_str(row.get_ref(13)?.as_str()?)
        .map_err(|error| invalid_crop(error.to_string()))?;
    crop.validate().map_err(invalid_crop)?;

    Ok(ConversionPreset {
        id: row.get(0)?,
        name: row.get(1)?,
        format: row.get(2)?,
        resize_mode: row.get(3)?,
        width: width.and_then(|value| u32::try_from(value).ok()),
        height: height.and_then(|value| u32::try_from(value).ok()),
        quality: u8::try_from(quality).unwrap_or(100),
        filename_component: row.get(7)?,
        filename_mode: row.get(8)?,
        output_directory: row.get(9)?,
        created_at: row.get(10)?,
        updated_at: row.get(11)?,
        crop,
        transform: Transform::from_value(row.get_ref(12)?.as_str()?).ok_or_else(|| {
            SqlError::FromSqlConversionFailure(
                12,
                rusqlite::types::Type::Text,
                "Unknown preset transformation".into(),
            )
        })?,
    })
}

fn normalize_request(request: &mut SavePresetRequest) {
    request.name = request.name.trim().to_string();
    request.format = request.format.trim().to_lowercase();
    request.resize_mode = request.resize_mode.trim().to_lowercase();
    request.filename_mode = request.filename_mode.trim().to_lowercase();
    request.output_directory = request.output_directory.trim().to_string();

    if request.resize_mode != "width" {
        request.width = None;
    }

    if request.resize_mode != "height" {
        request.height = None;
    }
}

fn validate_request(request: &SavePresetRequest) -> Result<(), PresetError> {
    if request.name.len() <= 3 {
        return Err(PresetError::Validation(
            "Preset name must be longer than 3 characters.".into(),
        ));
    }

    if !VALID_FORMATS.contains(&request.format.as_str()) {
        return Err(PresetError::Validation(
            "Choose a valid export format.".into(),
        ));
    }

    if !VALID_RESIZE_MODES.contains(&request.resize_mode.as_str()) {
        return Err(PresetError::Validation(
            "Choose a valid resolution mode.".into(),
        ));
    }

    match request.resize_mode.as_str() {
        "width" if !is_valid_dimension(request.width) => {
            return Err(PresetError::Validation(
                "Preset width must be between 1 and 9999.".into(),
            ));
        }
        "height" if !is_valid_dimension(request.height) => {
            return Err(PresetError::Validation(
                "Preset height must be between 1 and 9999.".into(),
            ));
        }
        _ => {}
    }

    if !(1..=100).contains(&request.quality) {
        return Err(PresetError::Validation(
            "Preset quality must be between 1 and 100.".into(),
        ));
    }

    if !VALID_FILENAME_MODES.contains(&request.filename_mode.as_str()) {
        return Err(PresetError::Validation("Choose prefix or postfix.".into()));
    }

    if request.output_directory.is_empty() {
        return Err(PresetError::Validation("Choose an output folder.".into()));
    }

    request.crop.validate().map_err(PresetError::Validation)
}

fn is_valid_dimension(value: Option<u32>) -> bool {
    value.is_some_and(|dimension| (1..=9999).contains(&dimension))
}

fn statistics_format_column(format: &ExportFormat) -> &'static str {
    match format {
        ExportFormat::Jpeg => "jpeg",
        ExportFormat::Png => "png",
        ExportFormat::Webp => "webp",
        ExportFormat::Avif => "avif",
    }
}

fn saturating_i64_from_u64(value: u64) -> i64 {
    i64::try_from(value).unwrap_or(i64::MAX)
}

fn saturating_i64_from_u128(value: u128) -> i64 {
    i64::try_from(value).unwrap_or(i64::MAX)
}

fn saturating_i64_from_usize(value: usize) -> i64 {
    i64::try_from(value).unwrap_or(i64::MAX)
}

#[cfg(test)]
mod tests {
    use rusqlite::Connection;

    use super::{
        initialize_schema, initialize_statistics_schema, load_statistics_with_connection,
        record_cli_usage_with_connection, record_conversion_statistics_with_connection,
        record_watched_folder_conversions_with_connection,
    };
    use crate::crop::{Anchor, Crop, Position};
    use crate::models::{ConversionSummary, ExportFormat, SavePresetRequest, Transform};

    fn preset_request(folder: &std::path::Path, marker: &str, format: &str) -> SavePresetRequest {
        SavePresetRequest {
            id: None,
            name: format!("Export {marker}"),
            format: format.into(),
            resize_mode: "none".into(),
            width: None,
            height: None,
            quality: 85,
            transform: Transform::Identity,
            crop: Crop::Original,
            filename_component: marker.into(),
            filename_mode: "prefix".into(),
            output_directory: folder.to_string_lossy().to_string(),
        }
    }

    fn stored_preset(
        connection: &Connection,
        folder: &std::path::Path,
        marker: &str,
        format: &str,
    ) -> crate::models::ConversionPreset {
        super::save_preset_with_connection(connection, preset_request(folder, marker, format))
            .expect("store preset")
    }

    #[test]
    fn migrates_existing_presets_in_place_with_identity_and_preserves_watched_links() {
        let mut connection = Connection::open_in_memory().unwrap();
        connection
            .execute_batch(super::CREATE_PRESETS_TABLE_SQL)
            .unwrap();
        connection
            .execute_batch(super::CREATE_MAGIC_DIRECTORIES_TABLE_SQL)
            .unwrap();
        connection
            .execute_batch(super::CREATE_MAGIC_DIRECTORY_PRESETS_TABLE_SQL)
            .unwrap();
        initialize_statistics_schema(&connection).unwrap();
        connection.execute_batch(
            "INSERT INTO presets (id, name, format, resize_mode, width, quality, filename_component,
                                  filename_mode, output_directory, updated_at)
             VALUES (42, 'Legacy', 'jpeg', 'width', 321, 78, '_web', 'postfix', '/tmp', '2020-01-02');
             INSERT INTO magic_directories (id, path) VALUES (9, '/tmp/input');
             INSERT INTO magic_directory_presets VALUES (9, 42, 0);
             UPDATE statistics SET jpeg = 6 WHERE id = 1;"
        ).unwrap();

        initialize_schema(&mut connection).unwrap();
        let preset = super::get_preset(&connection, 42).unwrap();
        assert_eq!(preset.transform, Transform::Identity);
        assert_eq!(preset.crop, Crop::Original);
        assert_eq!(preset.updated_at, "2020-01-02");
        assert_eq!(preset.filename_component, "_web");
        assert_eq!((preset.width, preset.quality), (Some(321), 78));
        let linked_id: i64 = connection
            .query_row(
                "SELECT preset_id FROM magic_directory_presets WHERE magic_directory_id = 9",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(linked_id, preset.id);
        assert_eq!(
            load_statistics_with_connection(&connection).unwrap().amount,
            6
        );
        assert!(connection
            .execute("UPDATE presets SET transform = 'rotate45'", [])
            .is_err());
    }

    #[test]
    fn adds_original_crop_to_transform_presets_and_keeps_copies_independent() {
        let mut connection = Connection::open_in_memory().unwrap();
        connection
            .execute_batch(super::CREATE_PRESETS_TABLE_SQL)
            .unwrap();
        connection
            .execute_batch(
                "ALTER TABLE presets ADD COLUMN transform TEXT NOT NULL DEFAULT 'identity';
                 INSERT INTO presets (id, name, format, resize_mode, quality, filename_mode,
                                      output_directory, transform)
                 VALUES (19, 'Rotated', 'png', 'none', 100, 'prefix', '/tmp', 'rotate90');",
            )
            .unwrap();
        initialize_schema(&mut connection).unwrap();
        let legacy = super::get_preset(&connection, 19).unwrap();
        assert_eq!(legacy.transform, Transform::Rotate90);
        assert_eq!(legacy.crop, Crop::Original);

        let mut payload = serde_json::to_value(&legacy).unwrap();
        payload.as_object_mut().unwrap().remove("crop");
        let mut edit: SavePresetRequest = serde_json::from_value(payload).unwrap();
        assert_eq!(edit.crop, Crop::Original);
        edit.crop = Crop::Ratio {
            width: 1200,
            height: 630,
            position: Position::Custom { x: 0.25, y: 0.75 },
        };
        let updated = super::save_preset_with_connection(&connection, edit.clone()).unwrap();
        assert_eq!(updated.crop, edit.crop);
        let mut copy: SavePresetRequest =
            serde_json::from_value(serde_json::to_value(&updated).unwrap()).unwrap();
        copy.id = None;
        copy.name = "Rotated Copy".into();
        let duplicate = super::save_preset_with_connection(&connection, copy.clone()).unwrap();
        assert_ne!(duplicate.id, legacy.id);
        assert_eq!(duplicate.crop, updated.crop);
        copy.id = Some(duplicate.id);
        copy.crop = Crop::Original;
        super::save_preset_with_connection(&connection, copy).unwrap();
        initialize_schema(&mut connection).unwrap();
        let saved = super::list_presets_with_connection(&connection).unwrap();
        assert_eq!(saved[0].crop, updated.crop);
        assert_eq!(saved[1].crop, Crop::Original);
        assert!(saved
            .iter()
            .all(|preset| preset.transform == Transform::Rotate90));
    }

    #[test]
    fn normalized_positions_keep_the_same_pixel_after_json_storage() {
        let mut connection = Connection::open_in_memory().unwrap();
        initialize_schema(&mut connection).unwrap();
        let mut request = preset_request(std::path::Path::new("/tmp"), "exact-", "png");
        request.crop = Crop::Size {
            width: 3,
            height: 2,
            // Rounding away a single bit during JSON parsing would put x just below 15.5.
            position: Position::Custom {
                x: 15.5 / 17.0,
                y: 0.5,
            },
        };
        let saved = super::save_preset_with_connection(&connection, request).unwrap();
        assert_eq!(saved.crop.rectangle(20, 2).unwrap().x, 16);
    }

    #[test]
    fn invalid_crop_never_overwrites_or_silently_disables_a_saved_crop() {
        let mut connection = Connection::open_in_memory().unwrap();
        initialize_schema(&mut connection).unwrap();
        let mut request = preset_request(std::path::Path::new("/tmp"), "test-", "png");
        request.crop = Crop::Ratio {
            width: 4,
            height: 3,
            position: Position::Anchor(Anchor::TopRight),
        };
        let saved = super::save_preset_with_connection(&connection, request.clone()).unwrap();
        request.id = Some(saved.id);
        request.crop = Crop::Size {
            width: 20,
            height: 10,
            position: Position::Custom { x: 1.1, y: 0.5 },
        };
        assert!(super::save_preset_with_connection(&connection, request).is_err());
        assert_eq!(
            super::get_preset_by_name(&connection, &saved.name)
                .unwrap()
                .crop,
            saved.crop
        );
        assert!(connection
            .execute("UPDATE presets SET crop = 'invalid'", [])
            .is_err());
        for invalid in [
            r#"{"mode":"ratio","width":0,"height":3,"position":"center"}"#,
            r#"{"mode":"unsupported"}"#,
        ] {
            connection
                .execute("UPDATE presets SET crop = ?1", [invalid])
                .unwrap();
            let error = super::get_preset(&connection, saved.id).unwrap_err();
            assert!(error.to_string().contains("Invalid preset crop"));
        }
    }

    #[test]
    fn saves_and_reloads_all_preset_orientations_on_create_and_update() {
        let mut connection = Connection::open_in_memory().unwrap();
        initialize_schema(&mut connection).unwrap();
        let mut request = preset_request(std::path::Path::new("/tmp"), "test-", "png");
        for transform in [
            Transform::Rotate90,
            Transform::Rotate180,
            Transform::Rotate270,
            Transform::FlipHorizontal,
            Transform::FlipVertical,
            Transform::Transpose,
            Transform::Transverse,
            Transform::Identity,
        ] {
            request.transform = transform;
            let saved = super::save_preset_with_connection(&connection, request.clone()).unwrap();
            request.id = Some(saved.id);
            assert_eq!(saved.transform, transform);
            let payload = serde_json::to_value(&saved).unwrap();
            assert_eq!(payload["transform"], transform.as_str());
            let edit: SavePresetRequest = serde_json::from_value(payload).unwrap();
            assert_eq!(edit.transform, transform);
            initialize_schema(&mut connection).unwrap();
            let by_name = super::get_preset_by_name(&connection, &request.name).unwrap();
            assert_eq!(by_name.transform, transform);
            let listed = super::list_presets_with_connection(&connection).unwrap();
            assert_eq!(listed.len(), 1);
            assert_eq!(listed[0].transform, transform);
        }
    }

    #[test]
    fn multi_export_applies_each_saved_transform_to_original_pixels() {
        use crate::{image_pipeline::convert_presets, models::ConversionImageInput};

        let mut connection = Connection::open_in_memory().unwrap();
        initialize_schema(&mut connection).unwrap();
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("photo.png");
        let original = image::RgbImage::from_fn(3, 2, |x, y| image::Rgb([x as u8, y as u8, 17]));
        original.save(&path).unwrap();
        let ids = [
            ("right-", Transform::Rotate90),
            ("mirror-", Transform::FlipHorizontal),
        ]
        .map(|(marker, transform)| {
            let mut request = preset_request(folder.path(), marker, "png");
            request.transform = transform;
            super::save_preset_with_connection(&connection, request)
                .unwrap()
                .id
        });
        let presets = super::get_presets_by_ids_with_connection(&connection, &ids).unwrap();
        let response = convert_presets(
            &[ConversionImageInput {
                path: path.to_string_lossy().into_owned(),
            }],
            &presets,
            |_| {},
            |_, _, _| {},
        )
        .unwrap();
        assert_eq!(response.summary.success_count, 2);
        let load = |name| image::open(folder.path().join(name)).unwrap().to_rgb8();
        assert_eq!(
            load("right-photo.png"),
            image::imageops::rotate90(&original)
        );
        assert_eq!(
            load("mirror-photo.png"),
            image::imageops::flip_horizontal(&original)
        );
        assert_eq!(load("photo.png"), original);
    }

    #[test]
    fn multi_export_crops_transformed_originals_and_counts_only_compatible_outputs() {
        use crate::{image_pipeline::convert_presets, models::ConversionImageInput};

        let mut connection = Connection::open_in_memory().unwrap();
        initialize_schema(&mut connection).unwrap();
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("photo.png");
        let original =
            image::RgbImage::from_fn(4, 3, |x, y| image::Rgb([x as u8 * 50, y as u8 * 80, 17]));
        original.save(&path).unwrap();

        let mut right = preset_request(folder.path(), "right-", "png");
        right.transform = Transform::Rotate90;
        right.crop = Crop::Size {
            width: 2,
            height: 2,
            position: Position::Anchor(Anchor::TopRight),
        };
        let mut mirror = preset_request(folder.path(), "mirror-", "png");
        mirror.transform = Transform::FlipHorizontal;
        mirror.crop = Crop::Edges {
            top: 1,
            right: 0,
            bottom: 0,
            left: 1,
        };
        mirror.resize_mode = "width".into();
        mirror.width = Some(6);
        let mut oversized = preset_request(folder.path(), "large-", "png");
        oversized.crop = Crop::Size {
            width: 5,
            height: 1,
            position: Position::default(),
        };

        let presets = [right, oversized, mirror]
            .map(|request| super::save_preset_with_connection(&connection, request).unwrap());
        let response = convert_presets(
            &[ConversionImageInput {
                path: path.to_string_lossy().into_owned(),
            }],
            &presets,
            |_| {},
            |format, summary, duration| {
                record_conversion_statistics_with_connection(&connection, format, summary, duration)
                    .unwrap()
            },
        )
        .unwrap();
        assert_eq!(response.summary.success_count, 2);
        assert_eq!(response.summary.failure_count, 1);
        assert_eq!(load_statistics_with_connection(&connection).unwrap().png, 2);
        assert!(!folder.path().join("large-photo.png").exists());
        let load = |name| image::open(folder.path().join(name)).unwrap().to_rgb8();
        assert_eq!(
            load("right-photo.png"),
            image::RgbImage::from_fn(2, 2, |x, y| original[(y, 1 - x)])
        );
        let cropped = image::RgbImage::from_fn(3, 2, |x, y| original[(2 - x, y + 1)]);
        assert_eq!(
            load("mirror-photo.png"),
            image::imageops::resize(&cropped, 6, 4, image::imageops::FilterType::Lanczos3)
        );
        assert_eq!(load("photo.png"), original);
    }

    #[test]
    fn multi_export_uses_originals_preserves_files_and_counts_only_successes() {
        use crate::{image_pipeline::convert_presets, models::ConversionImageInput};
        use std::fs;

        let mut connection = Connection::open_in_memory().unwrap();
        initialize_schema(&mut connection).unwrap();
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("photo.png");
        image::RgbImage::new(24, 12).save(&source).unwrap();
        let original = fs::read(&source).unwrap();
        let existing = dir.path().join("small-photo.jpg");
        fs::write(&existing, b"preserve").unwrap();
        let inputs = [
            ConversionImageInput {
                path: source.to_string_lossy().to_string(),
            },
            ConversionImageInput {
                path: dir.path().join("missing.png").to_string_lossy().to_string(),
            },
        ];
        let small = stored_preset(&connection, dir.path(), "small-", "jpeg");
        let archive = stored_preset(&connection, &dir.path().join("archive"), "full-", "png");
        let invalid = stored_preset(&connection, &existing, "unwritable-", "webp");
        let mut presets = super::get_presets_by_ids_with_connection(
            &connection,
            &[small.id, invalid.id, archive.id],
        )
        .unwrap();
        presets[0].resize_mode = "width".into();
        presets[0].width = Some(6);
        let mut progress = Vec::new();
        let response = convert_presets(
            &inputs,
            &presets,
            |done| progress.push(done),
            |format, summary, duration| {
                record_conversion_statistics_with_connection(
                    &connection,
                    format,
                    summary,
                    duration,
                )
                .unwrap();
            },
        )
        .unwrap();
        assert_eq!(progress, [1, 2, 3, 4, 5, 6]);
        assert_eq!(response.summary.success_count, 2);
        assert_eq!(response.summary.failure_count, 4);
        assert_eq!(
            response.results[0].output_name.as_deref(),
            Some("small-photo_1.jpg")
        );
        assert_eq!(response.results[0].converted_width, Some(6));
        assert_eq!(response.results[0].converted_height, Some(3));
        assert_eq!(
            response.results[4].preset_name.as_deref(),
            Some("Export full-")
        );
        assert_eq!(
            image::image_dimensions(dir.path().join("archive/full-photo.png")).unwrap(),
            (24, 12)
        );
        assert_eq!(fs::read(&source).unwrap(), original);
        assert_eq!(fs::read(&existing).unwrap(), b"preserve");
        assert!(response
            .results
            .iter()
            .filter(|result| !result.success)
            .all(|result| result.preset_name.is_some() && !result.message.is_empty()));
        let stats = load_statistics_with_connection(&connection).unwrap();
        assert_eq!(
            (stats.amount, stats.jpeg, stats.webp, stats.png),
            (2, 1, 0, 1)
        );
        assert_eq!(
            (
                stats.ui_uses,
                stats.cli_uses,
                stats.watched_folder_conversions
            ),
            (2, 0, 0)
        );
        assert_eq!(stats.input_bytes, 2 * original.len() as i64);
        assert_eq!(
            stats.output_bytes,
            response.summary.total_converted_size as i64
        );
        assert_eq!(
            response.summary.total_delta_bytes,
            stats.input_bytes - stats.output_bytes
        );
    }

    #[test]
    fn multi_export_rejects_conflicting_presets_before_creating_outputs() {
        use crate::{image_pipeline::convert_presets, models::ConversionImageInput};
        let mut connection = Connection::open_in_memory().unwrap();
        initialize_schema(&mut connection).unwrap();
        let dir = tempfile::tempdir().unwrap();
        let output = dir.path().join("outputs");
        let input = dir.path().join("x.png");
        image::RgbImage::new(4, 4).save(&input).unwrap();
        let images = [ConversionImageInput {
            path: input.to_string_lossy().to_string(),
        }];
        let first = stored_preset(&connection, &output, "x", "png");
        let mut other = stored_preset(&connection, &output, "y", "png");
        assert!(super::get_presets_by_ids_with_connection(&connection, &[first.id, 999]).is_err());
        for (marker, mode, reason) in [
            (" ", "prefix", "no prefix or postfix"),
            ("..", "prefix", "no prefix or postfix"),
            (" x ", "prefix", "same prefix"),
            ("x", "postfix", "written more than once"),
        ] {
            other.filename_mode = mode.into();
            other.filename_component = marker.into();
            let error = convert_presets(
                &images,
                &[first.clone(), other.clone()],
                |_| panic!("unexpected progress"),
                |_, _, _| panic!("unexpected statistics"),
            )
            .unwrap_err();
            assert!(error.contains(reason), "{error}");
            assert!(!output.exists());
        }
    }

    #[test]
    fn derives_ui_usage_from_total_cli_and_watched_folder_statistics() {
        let connection = Connection::open_in_memory().expect("database");
        initialize_statistics_schema(&connection).expect("schema");
        let successful = ConversionSummary {
            success_count: 3,
            failure_count: 0,
            total_original_size: 1000,
            total_converted_size: 600,
            total_delta_bytes: 400,
            total_percent_change: 40.0,
        };
        record_conversion_statistics_with_connection(
            &connection,
            &ExportFormat::Png,
            &successful,
            50,
        )
        .expect("successful UI batch");
        let failed = ConversionSummary {
            success_count: 0,
            failure_count: 2,
            total_original_size: 0,
            total_converted_size: 0,
            total_delta_bytes: 0,
            total_percent_change: 0.0,
        };
        record_conversion_statistics_with_connection(&connection, &ExportFormat::Png, &failed, 999)
            .expect("fully failed UI batch");
        let statistics = load_statistics_with_connection(&connection).expect("UI statistics");
        assert_eq!(statistics.ui_uses, 3);
        assert_eq!(statistics.amount, 3);
        assert_eq!(statistics.processing_time_ms, 50);

        let partial = ConversionSummary {
            success_count: 1,
            failure_count: 2,
            total_original_size: 200,
            total_converted_size: 100,
            total_delta_bytes: 100,
            total_percent_change: 50.0,
        };
        record_conversion_statistics_with_connection(&connection, &ExportFormat::Png, &partial, 25)
            .expect("partial UI batch");
        record_conversion_statistics_with_connection(
            &connection,
            &ExportFormat::Jpeg,
            &partial,
            25,
        )
        .expect("CLI conversion");
        record_cli_usage_with_connection(&connection).expect("CLI usage");
        record_conversion_statistics_with_connection(
            &connection,
            &ExportFormat::Webp,
            &partial,
            25,
        )
        .expect("watched conversion");
        record_watched_folder_conversions_with_connection(&connection, 1).expect("watched usage");
        let statistics = load_statistics_with_connection(&connection).expect("shared statistics");
        assert_eq!(statistics.ui_uses, 4);
        assert_eq!(statistics.cli_uses, 1);
        assert_eq!(statistics.watched_folder_conversions, 1);
        assert_eq!(statistics.amount, 6);
        assert_eq!(
            (statistics.png, statistics.jpeg, statistics.webp),
            (4, 1, 1)
        );
        assert_eq!(statistics.input_bytes, 1600);
        assert_eq!(statistics.output_bytes, 900);
        assert_eq!(statistics.saved_bytes, 700);
        assert_eq!(statistics.processing_time_ms, 125);

        // The existing CLI counter counts command runs, even for batch exports.
        record_conversion_statistics_with_connection(
            &connection,
            &ExportFormat::Jpeg,
            &successful,
            50,
        )
        .expect("CLI batch conversion");
        record_cli_usage_with_connection(&connection).expect("CLI batch usage");
        let statistics = load_statistics_with_connection(&connection).expect("batch statistics");
        assert_eq!(statistics.amount, 9);
        assert_eq!(statistics.cli_uses, 2);
        assert_eq!(statistics.watched_folder_conversions, 1);
        assert_eq!(statistics.ui_uses, 6);
    }

    #[test]
    fn ignores_the_old_ui_counter_and_keeps_derived_usage_nonnegative() {
        let connection = Connection::open_in_memory().expect("database");
        initialize_statistics_schema(&connection).expect("schema");
        connection
            .execute_batch(
                "ALTER TABLE statistics ADD COLUMN ui_uses INTEGER NOT NULL DEFAULT 0;
                 UPDATE statistics
                 SET png = 20, cli_uses = 3, watched_folder_conversions = 5, ui_uses = 999
                 WHERE id = 1;",
            )
            .expect("old UI counter");
        initialize_statistics_schema(&connection).expect("existing schema");
        let statistics = load_statistics_with_connection(&connection).expect("derived usage");
        assert_eq!(statistics.ui_uses, 12);
        let old_ui_uses: i64 = connection
            .query_row("SELECT ui_uses FROM statistics WHERE id = 1", [], |row| {
                row.get(0)
            })
            .expect("preserved old counter");
        assert_eq!(old_ui_uses, 999);

        connection
            .execute(
                "UPDATE statistics SET cli_uses = ?1, watched_folder_conversions = ?1 WHERE id = 1",
                [i64::MAX],
            )
            .expect("inconsistent legacy counters");
        let statistics = load_statistics_with_connection(&connection).expect("nonnegative usage");
        assert_eq!(statistics.ui_uses, 0);
    }

    #[test]
    fn adds_names_to_existing_watched_folders() {
        let mut connection = Connection::open_in_memory().expect("database");
        connection
            .execute_batch(
                "CREATE TABLE magic_directories (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    path TEXT NOT NULL UNIQUE CHECK (length(trim(path)) > 0),
                    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
                    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
                );
                INSERT INTO magic_directories (path, enabled)
                VALUES ('/tmp/legacy-watched-folder', 1);",
            )
            .expect("legacy watched folder schema");

        initialize_schema(&mut connection).expect("migration");

        let name: String = connection
            .query_row(
                "SELECT name FROM magic_directories WHERE id = 1",
                [],
                |row| row.get(0),
            )
            .expect("migrated name");
        assert_eq!(name, "Watched Folder 1");
    }

    #[test]
    fn migrates_existing_watched_folders_with_overwrite_disabled() {
        let mut connection = Connection::open_in_memory().expect("database");
        connection
            .execute_batch(
                "CREATE TABLE magic_directories (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    name TEXT NOT NULL DEFAULT 'Watched Folder'
                        CHECK (length(trim(name)) > 0),
                    path TEXT NOT NULL UNIQUE CHECK (length(trim(path)) > 0),
                    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
                    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
                );
                INSERT INTO magic_directories (name, path, enabled)
                VALUES ('Legacy Folder', '/tmp/legacy-watched-folder', 1);",
            )
            .expect("legacy watched folder schema");

        initialize_schema(&mut connection).expect("migration");
        let legacy: (String, String, bool, bool) = connection
            .query_row(
                "SELECT name, path, enabled, overwrite FROM magic_directories WHERE id = 1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .expect("migrated folder");
        assert_eq!(
            legacy,
            (
                "Legacy Folder".into(),
                "/tmp/legacy-watched-folder".into(),
                true,
                false
            )
        );
        assert!(connection
            .execute(
                "UPDATE magic_directories SET overwrite = 2 WHERE id = 1",
                []
            )
            .is_err());
        connection
            .execute(
                "UPDATE magic_directories SET overwrite = 1 WHERE id = 1",
                [],
            )
            .expect("enable overwrite");
        initialize_schema(&mut connection).expect("idempotent migration");
        assert!(connection
            .query_row(
                "SELECT overwrite FROM magic_directories WHERE id = 1",
                [],
                |row| row.get::<_, bool>(0)
            )
            .expect("preserved overwrite setting"));
    }

    #[test]
    fn migrates_cli_usage_without_resetting_existing_statistics() {
        let connection = Connection::open_in_memory().expect("database");
        connection
            .execute_batch(
                "CREATE TABLE statistics (
                    id INTEGER PRIMARY KEY CHECK (id = 1),
                    amount INTEGER GENERATED ALWAYS AS (
                        webp + avif + jpeg + png
                    ) STORED,
                    webp INTEGER NOT NULL DEFAULT 0 CHECK (webp >= 0),
                    avif INTEGER NOT NULL DEFAULT 0 CHECK (avif >= 0),
                    jpeg INTEGER NOT NULL DEFAULT 0 CHECK (jpeg >= 0),
                    png INTEGER NOT NULL DEFAULT 0 CHECK (png >= 0),
                    input_bytes INTEGER NOT NULL DEFAULT 0 CHECK (input_bytes >= 0),
                    output_bytes INTEGER NOT NULL DEFAULT 0 CHECK (output_bytes >= 0),
                    processing_time_ms INTEGER NOT NULL DEFAULT 0
                        CHECK (processing_time_ms >= 0),
                    saved_bytes INTEGER GENERATED ALWAYS AS (
                        CASE
                            WHEN input_bytes > output_bytes THEN input_bytes - output_bytes
                            ELSE 0
                        END
                    ) STORED,
                    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    last_conversion_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
                );
                INSERT INTO statistics (
                    id, webp, avif, jpeg, png, input_bytes, output_bytes, processing_time_ms
                ) VALUES (1, 4, 3, 2, 1, 1000, 600, 250);",
            )
            .expect("legacy statistics");

        initialize_statistics_schema(&connection).expect("migration");
        let statistics = load_statistics_with_connection(&connection).expect("statistics");

        assert_eq!(statistics.amount, 10);
        assert_eq!(statistics.cli_uses, 0);
        assert_eq!(statistics.ui_uses, 10);
        assert_eq!(statistics.watched_folder_conversions, 0);
        assert_eq!(statistics.saved_bytes, 400);

        record_cli_usage_with_connection(&connection).expect("first CLI use");
        record_cli_usage_with_connection(&connection).expect("second CLI use");
        record_watched_folder_conversions_with_connection(&connection, 3)
            .expect("watched folder conversions");

        let statistics = load_statistics_with_connection(&connection).expect("updated statistics");
        assert_eq!(statistics.amount, 10);
        assert_eq!(statistics.cli_uses, 2);
        assert_eq!(statistics.watched_folder_conversions, 3);
        assert_eq!(statistics.ui_uses, 5);

        initialize_statistics_schema(&connection).expect("existing usage schema");
        initialize_statistics_schema(&connection).expect("idempotent initialization");
        let migrated = load_statistics_with_connection(&connection).expect("migrated usage");
        assert_eq!(migrated.ui_uses, 5);
        assert_eq!(migrated.cli_uses, 2);
        assert_eq!(migrated.watched_folder_conversions, 3);
        assert_eq!(
            (migrated.webp, migrated.avif, migrated.jpeg, migrated.png),
            (4, 3, 2, 1)
        );
        assert_eq!(migrated.amount, 10);
        assert_eq!(
            (
                migrated.input_bytes,
                migrated.output_bytes,
                migrated.saved_bytes
            ),
            (1000, 600, 400)
        );
        assert_eq!(migrated.processing_time_ms, 250);
        assert_eq!(migrated.created_at, statistics.created_at);
        assert_eq!(migrated.last_conversion_at, statistics.last_conversion_at);
    }
}
