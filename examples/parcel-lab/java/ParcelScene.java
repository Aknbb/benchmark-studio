import java.util.HashMap;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

/** The small flat scene format shared with the Three.js target. */
final class ParcelScene {
    private static final Pattern FIELD = Pattern.compile(
            "\\s*\"([A-Za-z]+)\"\\s*:\\s*(\"(?:[^\"\\\\\\p{Cntrl}]|\\\\[\"\\\\/])*\"|-?\\d+(?:\\.\\d+)?)\\s*([,}])");
    private static final Set<String> FIELDS = Set.of("schemaVersion", "name", "parcelCount", "lanes", "speed", "seed", "detail", "view");
    private static final Set<String> DETAILS = Set.of("light", "standard", "heavy");
    private static final Set<String> VIEWS = Set.of("sorting", "inspection", "routing", "handling");

    final String name;
    final int parcelCount;
    final int lanes;
    final double speed;
    final int seed;
    final String detail;
    final String view;

    private ParcelScene(Map<String, String> fields) {
        if (!fields.keySet().equals(FIELDS)) {
            throw new IllegalArgumentException("Unsupported parcel scene format.");
        }
        integer(fields, "schemaVersion", 1, 1);
        name = text(fields, "name");
        parcelCount = integer(fields, "parcelCount", 1, 8000);
        lanes = integer(fields, "lanes", 1, 24);
        speed = Double.parseDouble(fields.getOrDefault("speed", "0"));
        seed = integer(fields, "seed", 0, 1_000_000_000);
        detail = text(fields, "detail");
        view = text(fields, "view");
        if (name.isBlank() || name.length() > 72 || parcelCount < lanes || speed < 0.01 || speed > 2
                || !DETAILS.contains(detail) || !VIEWS.contains(view)) {
            throw new IllegalArgumentException("Parcel scene settings are out of range.");
        }
    }

    static ParcelScene parse(String source) {
        String json = source.strip();
        if (json.length() > 8192 || !json.startsWith("{")) {
            throw new IllegalArgumentException("Expected a parcel scene JSON object.");
        }
        var fields = new HashMap<String, String>();
        var field = FIELD.matcher(json);
        int next = 1;
        while (field.region(next, json.length()).lookingAt()) {
            if (fields.putIfAbsent(field.group(1), field.group(2)) != null) {
                throw new IllegalArgumentException("Duplicate parcel scene field: " + field.group(1));
            }
            next = field.end();
            if (field.group(3).equals("}") && next == json.length()) return new ParcelScene(fields);
            if (field.group(3).equals("}")) break;
        }
        throw new IllegalArgumentException("Invalid parcel scene JSON.");
    }

    private static int integer(Map<String, String> fields, String key, int minimum, int maximum) {
        int value = Integer.parseInt(fields.getOrDefault(key, ""));
        if (value < minimum || value > maximum) throw new IllegalArgumentException("Out of range: " + key);
        return value;
    }

    private static String text(Map<String, String> fields, String key) {
        String value = fields.getOrDefault(key, "");
        if (!value.startsWith("\"")) throw new IllegalArgumentException("Expected text: " + key);
        return value.substring(1, value.length() - 1).replaceAll("\\\\([\"\\\\/])", "$1");
    }

    double initialPhase(int index) {
        int lane = index % lanes;
        int perLane = (parcelCount + lanes - 1) / lanes;
        return (index / lanes / (double) perLane + (lane * 17 + seed) % 101 / 101.0) % 1.0;
    }
}
