fn validated_url(value: &str) -> Result<tauri::Url, String> {
    let url = tauri::Url::parse(value).map_err(|_| "The link is not a valid URL.")?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("Only HTTP and HTTPS links without credentials can be opened.".into());
    }
    Ok(url)
}

#[tauri::command]
pub(crate) async fn open_external_url(url: String) -> Result<(), String> {
    let url = validated_url(&url)?;
    #[cfg(target_os = "macos")]
    {
        let status = tokio::process::Command::new("open")
            .arg("--")
            .arg(url.as_str())
            .status()
            .await
            .map_err(|error| format!("Unable to open the link: {error}"))?;
        if status.success() {
            Ok(())
        } else {
            Err("The default browser could not open the link.".into())
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = url;
        Err("Opening external links is only available on macOS.".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_web_links_and_preserves_their_parameters() {
        let link = "https://oliverjessner.at/bulkpixel?ref=about#download";
        assert_eq!(validated_url(link).unwrap().as_str(), link);
        assert!(validated_url("http://example.com/").is_ok());
    }

    #[test]
    fn refuses_local_files_scripts_credentials_and_command_arguments() {
        for value in [
            "file:///etc/hosts",
            "javascript:alert(1)",
            "data:text/html,test",
            "--help",
            "https://user:secret@example.com",
            "not a URL",
        ] {
            assert!(validated_url(value).is_err(), "{value}");
        }
    }
}
