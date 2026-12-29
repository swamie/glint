fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-env-changed=GLINT_BUILD_TAG");
    println!("cargo:rustc-env=GLINT_BUILD_TAG={}", std::env::var("GLINT_BUILD_TAG").unwrap_or_default());
    println!("cargo:rerun-if-env-changed=TAURI_CONFIG");
    println!("cargo:rustc-env=GLINT_IDENTIFIER={}", identifier());
    let windows = tauri_build::WindowsAttributes::new().app_manifest(MANIFEST);
    tauri_build::try_build(tauri_build::Attributes::new().windows_attributes(windows)).expect("failed to run tauri-build");
}

fn identifier() -> String {
    let in_text = |text: &str| Some(text.split_once("\"identifier\"")?.1.split('"').nth(1)?.to_string());
    let conf = std::fs::read_to_string("tauri.conf.json").expect("tauri.conf.json");
    std::env::var("TAURI_CONFIG").ok().and_then(|c| in_text(&c)).or_else(|| in_text(&conf)).expect("tauri.conf.json has an identifier")
}

const MANIFEST: &str = r#"<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">
  <dependency>
    <dependentAssembly>
      <assemblyIdentity
        type="win32"
        name="Microsoft.Windows.Common-Controls"
        version="6.0.0.0"
        processorArchitecture="*"
        publicKeyToken="6595b64144ccf1df"
        language="*"
      />
    </dependentAssembly>
  </dependency>
  <trustInfo xmlns="urn:schemas-microsoft-com:asm.v3">
    <security>
      <requestedPrivileges>
        <requestedExecutionLevel level="asInvoker" uiAccess="false" />
      </requestedPrivileges>
    </security>
  </trustInfo>
</assembly>
"#;
