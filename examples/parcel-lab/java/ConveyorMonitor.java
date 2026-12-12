import java.awt.Dimension;
import java.awt.Graphics;
import java.awt.Graphics2D;
import java.awt.image.BufferedImage;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.net.HttpURLConnection;
import java.net.Proxy;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import javax.imageio.ImageIO;
import javax.swing.JFrame;
import javax.swing.JPanel;
import javax.swing.SwingUtilities;
import javax.swing.Timer;

/** Standalone Java2D application. Studio's only timing signal is /start. */
public final class ConveyorMonitor extends JPanel {
    private static final int WIDTH = 960;
    private static final int HEIGHT = 600;
    private static final String TITLE = "Conveyor Monitor";
    private final ConveyorDrawing drawing;
    private final Java2DRenderer renderer;
    private final CompletableFuture<Dimension> firstDraw = new CompletableFuture<>();
    private final long previewStart = System.nanoTime();
    private volatile Measurement measurement;

    private ConveyorMonitor(ParcelScene scene, boolean benchmark, BufferedImage[] markers) {
        drawing = ConveyorDrawing.create(scene, WIDTH, HEIGHT, markers);
        renderer = benchmark ? Java2DRenderer.configured() : null;
        setPreferredSize(new Dimension(WIDTH, HEIGHT));
        getAccessibleContext().setAccessibleName(TITLE + ": " + scene.name);
    }

    public static void main(String[] args) throws Exception {
        System.setProperty("sun.java2d.uiScale", "1.0");
        if (args.length <= 1) {
            Path file = Path.of(args.length == 1 ? args[0] : "../scenes/java-routing.json");
            var scene = ParcelScene.parse(Files.readString(file));
            var markers = loadMarkers(scene, file.toUri());
            SwingUtilities.invokeLater(() -> new ConveyorMonitor(scene, false, markers).showWindow());
            return;
        }

        if (args.length != 5 || !args[1].equals("timed") || !(args[2].equals("bench") || args[2].equals("open"))) {
            throw new IllegalArgumentException("Expected a scene file or a timed Benchmark Studio session.");
        }
        var origin = URI.create(args[0]);
        if (!"http".equals(origin.getScheme()) || !"127.0.0.1".equals(origin.getHost()) || origin.getPort() <= 0
                || origin.getUserInfo() != null || !origin.getPath().isEmpty() || origin.getQuery() != null
                || origin.getFragment() != null || !args[3].matches("/examples/parcel-lab/scenes/[a-z0-9-]+\\.json")) {
            throw new IllegalArgumentException("Expected a loopback session and a bundled parcel scene.");
        }
        boolean benchmark = args[2].equals("bench");
        var sceneFile = origin.resolve(args[3]);
        var scene = ParcelScene.parse(read(sceneFile, 5000, 8192));
        var view = new ConveyorMonitor(scene, benchmark, loadMarkers(scene, sceneFile));
        SwingUtilities.invokeAndWait(view::showWindow);
        if (benchmark) {
            try {
                Dimension size = view.firstDraw.get(25, TimeUnit.SECONDS);
                String duration = read(origin.resolve("/start?width=" + size.width + "&height=" + size.height),
                        330_000, 16).strip();
                long started = System.nanoTime();
                int windowMs = Integer.parseInt(duration);
                if (windowMs < 1000 || windowMs > 600_000) throw new IOException("Invalid measurement duration.");
                view.measurement = new Measurement(started, windowMs);
            } catch (Exception failure) {
                System.err.println("Benchmark Studio could not start the measurement: " + failure.getMessage());
                System.exit(1);
            }
        }
    }

    static BufferedImage[] loadMarkers(ParcelScene scene, URI sceneFile) throws IOException {
        if (!scene.view.equals("handling")) return new BufferedImage[0];
        String[] names = {"fragile", "dry", "cold", "upright", "express", "return"};
        var markers = new BufferedImage[names.length];
        for (int i = 0; i < names.length; i++) {
            var uri = sceneFile.resolve("../markers/" + names[i] + ".png");
            markers[i] = "file".equals(uri.getScheme())
                    ? ImageIO.read(Path.of(uri).toFile())
                    : ImageIO.read(new ByteArrayInputStream(readBytes(uri, 5000, 2 * 1024 * 1024)));
            if (markers[i] == null) throw new IOException("Invalid parcel icon: " + names[i]);
        }
        return markers;
    }

    private static String read(URI uri, int timeout, int maximum) throws IOException {
        return new String(readBytes(uri, timeout, maximum), StandardCharsets.UTF_8);
    }

    private static byte[] readBytes(URI uri, int timeout, int maximum) throws IOException {
        var connection = (HttpURLConnection) uri.toURL().openConnection(Proxy.NO_PROXY);
        connection.setInstanceFollowRedirects(false);
        connection.setConnectTimeout(5000);
        connection.setReadTimeout(timeout);
        try (var body = connection.getInputStream()) {
            if (connection.getResponseCode() != 200) throw new IOException("Unexpected session response.");
            byte[] bytes = body.readNBytes(maximum + 1);
            if (bytes.length > maximum) throw new IOException("Session response too long.");
            return bytes;
        } finally {
            connection.disconnect();
        }
    }

    private void showWindow() {
        var frame = new JFrame(TITLE + " | Parcel Lab");
        frame.setDefaultCloseOperation(JFrame.EXIT_ON_CLOSE);
        frame.setResizable(false);
        frame.add(this);
        frame.pack();
        frame.setLocationRelativeTo(null);
        frame.setVisible(true);
        // Swing coalesces repaints while the renderer is busy.
        new Timer(4, event -> {
            if (frame.isActive()) repaint();
        }).start();
    }

    @Override protected void paintComponent(Graphics graphics) {
        if (getWidth() == 0 || getHeight() == 0) return;
        var surface = (Graphics2D) graphics.create();
        try {
            long now = System.nanoTime();
            var current = measurement;
            long elapsed = now - (current == null ? previewStart : current.start);
            drawing.paint(surface, elapsed / 1_000_000_000.0);
            if (renderer != null && current != null
                    && renderer.observe(surface, TimeUnit.NANOSECONDS.toMillis(elapsed), current.windowMs)) {
                renderer.publish();
            }
            if (!firstDraw.isDone()) {
                var transform = surface.getTransform();
                firstDraw.complete(new Dimension((int) Math.round(getWidth() * transform.getScaleX()),
                        (int) Math.round(getHeight() * transform.getScaleY())));
            }
        } finally {
            surface.dispose();
        }
    }

    private static final class Measurement {
        private final long start;
        private final int windowMs;

        private Measurement(long start, int windowMs) {
            this.start = start;
            this.windowMs = windowMs;
        }
    }
}
