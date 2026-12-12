import java.awt.Graphics2D;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.InvalidPathException;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.regex.Pattern;

final class Java2DRenderer {
    private static final Pattern RUN_ID = Pattern.compile("[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}");
    private final Path output;
    private final String token;
    private Snapshot early;
    private Snapshot late;

    private Java2DRenderer(Path output, String token) {
        this.output = output;
        this.token = token;
    }

    static Java2DRenderer configured() {
        String path = System.getProperty("benchmark.studio.rendererPath");
        String token = System.getProperty("benchmark.studio.rendererToken");
        if (path == null || token == null || !RUN_ID.matcher(token).matches()) return null;
        try {
            var output = Path.of(path);
            return output.isAbsolute() && Path.of("java-renderer.json").equals(output.getFileName())
                    ? new Java2DRenderer(output, token) : null;
        } catch (InvalidPathException unavailable) {
            return null;
        }
    }

    boolean observe(Graphics2D graphics, long elapsed, int duration) {
        if (late != null || elapsed >= duration) return false;
        if (early == null && elapsed >= duration / 4 && elapsed < duration / 2) early = read(graphics, elapsed);
        if (early != null && elapsed >= duration - duration / 4) {
            late = read(graphics, elapsed);
            return true;
        }
        return false;
    }

    private static Snapshot read(Graphics2D graphics, long elapsed) {
        var config = graphics.getDeviceConfiguration();
        String implementation = config == null ? "" : config.getClass().getName();
        if (implementation.equals("sun.awt.image.BufferedImageGraphicsConfig")) {
            return new Snapshot("software", null, elapsed);
        }
        if (implementation.equals("sun.java2d.opengl.WGLGraphicsConfig")) {
            try {
                Object caps = config.getClass().getMethod("getContextCapabilities").invoke(config);
                var type = Class.forName("sun.java2d.pipe.hw.ContextCapabilities");
                Object value = type.getMethod("getAdapterId").invoke(caps);
                if (value instanceof String) {
                    String adapter = ((String) value).strip();
                    if (!adapter.isEmpty() && adapter.length() <= 200 && adapter.codePoints().noneMatch(Character::isISOControl)) {
                        return new Snapshot("wgl", adapter, elapsed);
                    }
                }
            } catch (ReflectiveOperationException | RuntimeException unavailable) {
                return new Snapshot("unavailable", null, elapsed);
            }
        }
        return new Snapshot("unavailable", null, elapsed);
    }

    void publish() {
        String report = "{\"schemaVersion\":1,\"token\":\"" + token + "\",\"pid\":" + ProcessHandle.current().pid()
                + ",\"early\":" + early.json() + ",\"late\":" + late.json() + "}";
        Path temporary = null;
        try {
            temporary = Files.createTempFile(output.getParent(), "java-renderer-", ".tmp");
            Files.writeString(temporary, report);
            Files.move(temporary, output, StandardCopyOption.ATOMIC_MOVE);
        } catch (IOException unavailable) {
            System.err.println("Java2D renderer diagnostics could not be published.");
        } finally {
            if (temporary != null) {
                try { Files.deleteIfExists(temporary); }
                catch (IOException unavailable) { System.err.println("Java2D renderer temporary file could not be removed."); }
            }
        }
    }

    private static final class Snapshot {
        private final String pipeline;
        private final String adapter;
        private final long elapsed;

        Snapshot(String pipeline, String adapter, long elapsed) {
            this.pipeline = pipeline;
            this.adapter = adapter;
            this.elapsed = elapsed;
        }

        String json() {
            String renderer = adapter == null ? "null" : "\"" + adapter.replace("\\", "\\\\").replace("\"", "\\\"") + "\"";
            return "{\"pipeline\":\"" + pipeline + "\",\"renderer\":" + renderer + ",\"atMs\":" + elapsed + "}";
        }
    }
}
