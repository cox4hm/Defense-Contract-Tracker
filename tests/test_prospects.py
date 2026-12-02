"""The parts of the buyer search that don't need USAspending or a database."""
from app import prospects as P


def test_parse_codes():
    assert P.parse_codes("5180, 6545") == ["5180", "6545"]
    assert P.parse_codes("6545 6545;5180") == ["5180", "6545"]
    assert P.parse_codes("") is None
    assert P.parse_codes("518") is None
    assert P.parse_codes("J998") is None              # services aren't products
    assert P.parse_codes(",".join(["5180"] * 3 + [str(1000 + i) for i in range(8)])) is None


def test_psc_filter_uses_the_product_tree():
    assert P.psc_filter(["5180"]) == {"require": [["Product", "51", "5180"]]}


def test_office_code_is_the_contract_number_prefix():
    assert P.office_code("W912CH25F0185") == "W912CH"
    assert P.office_code("spe8ej23d0001") == "SPE8EJ"
    assert P.office_code("N0002408C2110-N6") == "N00024"
    assert P.office_code("AB-12") is None
    assert P.office_code(None) is None


def test_every_family_has_valid_codes():
    for key, (label, codes, blurb) in P.FAMILIES.items():
        assert P.parse_codes(",".join(codes)) == sorted(codes), key
        assert label and blurb


def test_csv_rows():
    payload = {
        "offices": [{"code": "W912CH", "name": "ACC Detroit", "branch": "Army", "count": 3, "amount": 1234.567,
                     "sellers": 2, "top_seller": "ACME", "top_share": 0.75}],
        "contracts": [{"id": "CONT_AWD_X", "award_id": "W912CH25F0185", "office": "W912CH", "office_name": None,
                       "branch": "Army", "recipient": "ACME", "description": "Tool kits", "amount": 10.0,
                       "start_date": "2025-01-01", "end_date": None, "psc": "5180", "psc_desc": "Hand tools", "state": "MI"}],
    }
    head, rows = P.csv_rows(payload, "offices")
    assert head[0] == "office_code" and rows == [["W912CH", "ACC Detroit", "Army", 3, 1234.57, 2, "ACME", "75%"]]
    head, rows = P.csv_rows(payload, "contracts")
    assert rows[0][0] == "W912CH25F0185" and rows[0][2] == "" and rows[0][-1].endswith("/award/CONT_AWD_X")
